import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { Scope, SourceLocation, SourceRef, SourceTarget } from '../shared/types';
import { FriendlyError } from './errors';
import { isSensitivePath, readWorkspaceText } from './files';
import { availableScopes, callableAt, documentSymbols, fromRangeData, symbolAt, toRangeData, type CodeSymbol } from './symbols';

export interface ResolvedScope {
  document: vscode.TextDocument;
  range: vscode.Range;
  title: string;
  symbol?: CodeSymbol;
  symbols: CodeSymbol[];
  target: SourceTarget;
}

export interface ExplanationContext extends ResolvedScope {
  primary: SourceRef;
  sources: SourceRef[];
  fingerprint: string;
}

export function sourceLocation(uri: vscode.Uri, range: vscode.Range): SourceLocation {
  return { uri: uri.toString(), path: vscode.workspace.asRelativePath(uri, false), range: toRangeData(range) };
}

function makeSource(uri: vscode.Uri, range: vscode.Range, idValue: string, reason: string, excerpt: string): SourceRef {
  return { ...sourceLocation(uri, range), id: idValue, reason, excerpt };
}

export async function targetFromEditor(editor: vscode.TextEditor): Promise<SourceTarget> {
  return createTarget(editor.document.uri, editor.selection.active, editor.selection);
}

export async function createTarget(uri: vscode.Uri, position: vscode.Position, selection?: vscode.Range): Promise<SourceTarget> {
  const document = await vscode.workspace.openTextDocument(uri);
  const hasSelection = Boolean(selection && !selection.isEmpty);
  return {
    uri: uri.toString(),
    path: vscode.workspace.asRelativePath(uri, false),
    documentVersion: document.version,
    position: { line: position.line, character: position.character },
    selection: selection ? toRangeData(selection) : undefined,
    hasSelection,
    availableScopes: await availableScopes(document, position, hasSelection),
  };
}

export async function resolveScope(target: SourceTarget, scope: Scope): Promise<ResolvedScope> {
  const uri = vscode.Uri.parse(target.uri);
  if (isSensitivePath(uri.path)) {
    throw new FriendlyError('This file is excluded by CodeScope’s privacy settings.');
  }
  const document = await vscode.workspace.openTextDocument(uri);
  const position = new vscode.Position(
    Math.min(target.position.line, Math.max(0, document.lineCount - 1)),
    target.position.character,
  );
  const symbols = await documentSymbols(document);
  let range: vscode.Range;
  let title: string;
  let symbol: CodeSymbol | undefined;

  switch (scope) {
    case 'selection': {
      if (!target.selection || !target.hasSelection) {
        throw new FriendlyError('Select some code first, or choose a different scope.');
      }
      range = fromRangeData(target.selection);
      title = `Selection · lines ${range.start.line + 1}–${range.end.line + 1}`;
      break;
    }
    case 'function':
      symbol = callableAt(symbols, position);
      if (!symbol) throw new FriendlyError('No containing function or method was found. Try a selection instead.');
      range = symbol.range;
      title = symbol.name;
      break;
    case 'class':
      symbol = symbolAt(symbols, position, 'class');
      if (!symbol) throw new FriendlyError('No containing class, interface, struct, or enum was found.');
      range = symbol.range;
      title = symbol.name;
      break;
    case 'file': {
      const lastLine = document.lineAt(document.lineCount - 1);
      range = new vscode.Range(0, 0, lastLine.lineNumber, lastLine.text.length);
      title = document.uri.path.split('/').pop() ?? 'Current file';
      break;
    }
    default:
      range = document.lineAt(position.line).range;
      title = `Line ${position.line + 1}`;
  }

  const updatedTarget: SourceTarget = {
    ...target,
    documentVersion: document.version,
    availableScopes: await availableScopes(document, position, target.hasSelection),
  };
  return { document, range, title, symbol, symbols, target: updatedTarget };
}

function locationParts(location: vscode.Location | vscode.LocationLink): { uri: vscode.Uri; range: vscode.Range } {
  if ('targetUri' in location) {
    return { uri: location.targetUri, range: location.targetSelectionRange ?? location.targetRange };
  }
  return { uri: location.uri, range: location.range };
}

async function definitions(document: vscode.TextDocument, position: vscode.Position): Promise<Array<{ uri: vscode.Uri; range: vscode.Range }>> {
  try {
    const result = await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
      'vscode.executeDefinitionProvider', document.uri, position,
    );
    return (result ?? []).slice(0, 5).map(locationParts);
  } catch {
    return [];
  }
}

async function references(document: vscode.TextDocument, position: vscode.Position): Promise<Array<{ uri: vscode.Uri; range: vscode.Range }>> {
  try {
    const result = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeReferenceProvider', document.uri, position,
    );
    return (result ?? []).map(locationParts);
  } catch {
    return [];
  }
}

async function contextRange(uri: vscode.Uri, range: vscode.Range): Promise<{ range: vscode.Range; text: string } | undefined> {
  try {
    if (isSensitivePath(uri.path)) return undefined;
    const document = await vscode.workspace.openTextDocument(uri);
    const symbols = await documentSymbols(document);
    const containing = callableAt(symbols, range.start);
    const sourceRange = containing?.range ?? new vscode.Range(
      Math.max(0, range.start.line - 18), 0,
      Math.min(document.lineCount - 1, range.end.line + 24),
      document.lineAt(Math.min(document.lineCount - 1, range.end.line + 24)).text.length,
    );
    return { range: sourceRange, text: document.getText(sourceRange).slice(0, 7_000) };
  } catch {
    return undefined;
  }
}

function sourceKey(uri: vscode.Uri, range: vscode.Range): string {
  return `${uri.toString()}:${range.start.line}:${range.end.line}`;
}

export async function collectExplanationContext(
  target: SourceTarget,
  scope: Scope,
  detail: 'quick' | 'deep',
  token: vscode.CancellationToken,
): Promise<ExplanationContext> {
  const resolved = await resolveScope(target, scope);
  const { document, range } = resolved;
  const maxFiles = vscode.workspace.getConfiguration('codescope').get<number>('maxContextFiles', 10);
  const maxReferences = vscode.workspace.getConfiguration('codescope').get<number>('maxReferences', 12);
  const primary = makeSource(
    document.uri, range, 'S1', `Primary ${scope}`,
    document.getText(range).slice(0, scope === 'file' || scope === 'class' ? 36_000 : 24_000),
  );
  const sources = [primary];
  const seen = new Set([sourceKey(document.uri, range)]);
  const files = new Set([document.uri.toString()]);

  const addLocation = async (location: { uri: vscode.Uri; range: vscode.Range }, reason: string) => {
    if (token.isCancellationRequested || files.size >= maxFiles && !files.has(location.uri.toString())) return;
    const data = await contextRange(location.uri, location.range);
    if (!data) return;
    const key = sourceKey(location.uri, data.range);
    if (seen.has(key)) return;
    seen.add(key);
    files.add(location.uri.toString());
    sources.push(makeSource(location.uri, data.range, `S${sources.length + 1}`, reason, data.text));
  };

  const symbolPosition = resolved.symbol?.selectionRange.start ?? positionForContext(document, range);
  if (scope !== 'file') {
    for (const definition of await definitions(document, symbolPosition)) {
      await addLocation(definition, 'Definition');
    }
  }

  if (detail === 'deep' && resolved.symbol) {
    const refs = await references(document, resolved.symbol.selectionRange.start);
    for (const reference of refs.slice(0, Math.min(maxReferences, 8))) {
      await addLocation(reference, 'Usage or caller');
    }
  }

  if (scope === 'file' && files.size < maxFiles) {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (folder) {
      const manifestNames = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod'];
      for (const name of manifestNames) {
        const uri = vscode.Uri.joinPath(folder.uri, name);
        const text = await readWorkspaceText(uri, 6_000);
        if (!text) continue;
        files.add(uri.toString());
        sources.push(makeSource(uri, new vscode.Range(0, 0, 0, 0), `S${sources.length + 1}`, 'Project manifest', text));
        if (files.size >= maxFiles) break;
      }
    }
  }

  const fingerprint = crypto.createHash('sha256')
    .update(`${scope}|${detail}|${document.version}|${sources.map((source) => `${source.id}:${source.excerpt}`).join('|')}`)
    .digest('hex');
  return { ...resolved, primary, sources, fingerprint };
}

function positionForContext(document: vscode.TextDocument, range: vscode.Range): vscode.Position {
  if (!range.isEmpty) return range.start;
  return document.getWordRangeAtPosition(range.start)?.start ?? range.start;
}

export function cleanCitations(markdown: string, validSourceIds: string[]): string {
  const valid = new Set(validSourceIds);
  return markdown.replace(/\[S\d+\]/g, (citation) => valid.has(citation.slice(1, -1)) ? citation : '');
}
