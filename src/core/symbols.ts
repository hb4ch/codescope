import * as vscode from 'vscode';
import type { Scope } from '../shared/types';

export interface CodeSymbol {
  name: string;
  detail: string;
  kind: vscode.SymbolKind;
  range: vscode.Range;
  selectionRange: vscode.Range;
  children: CodeSymbol[];
}

const FUNCTION_KINDS = new Set([
  vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor,
]);
const CLASS_KINDS = new Set([
  vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.Struct,
  vscode.SymbolKind.Enum,
]);

export function toRangeData(range: vscode.Range) {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character },
  };
}

export function fromRangeData(range: { start: { line: number; character: number }; end: { line: number; character: number } }): vscode.Range {
  return new vscode.Range(
    new vscode.Position(range.start.line, range.start.character),
    new vscode.Position(range.end.line, range.end.character),
  );
}

function convert(symbol: vscode.DocumentSymbol | vscode.SymbolInformation): CodeSymbol {
  if ('selectionRange' in symbol) {
    return {
      name: symbol.name,
      detail: symbol.detail,
      kind: symbol.kind,
      range: symbol.range,
      selectionRange: symbol.selectionRange,
      children: symbol.children.map(convert),
    };
  }
  return {
    name: symbol.name,
    detail: symbol.containerName,
    kind: symbol.kind,
    range: symbol.location.range,
    selectionRange: symbol.location.range,
    children: [],
  };
}

function flatten(symbols: CodeSymbol[]): CodeSymbol[] {
  return symbols.flatMap((symbol) => [symbol, ...flatten(symbol.children)]);
}

export async function documentSymbols(document: vscode.TextDocument): Promise<CodeSymbol[]> {
  try {
    const result = await vscode.commands.executeCommand<Array<vscode.DocumentSymbol | vscode.SymbolInformation>>(
      'vscode.executeDocumentSymbolProvider', document.uri,
    );
    return (result ?? []).map(convert);
  } catch {
    return [];
  }
}

function smallestContaining(symbols: CodeSymbol[], position: vscode.Position, kinds: Set<vscode.SymbolKind>): CodeSymbol | undefined {
  return flatten(symbols)
    .filter((symbol) => kinds.has(symbol.kind) && symbol.range.contains(position))
    .sort((a, b) => rangeSize(a.range) - rangeSize(b.range))[0];
}

function rangeSize(range: vscode.Range): number {
  return (range.end.line - range.start.line) * 10_000 + (range.end.character - range.start.character);
}

export function symbolAt(symbols: CodeSymbol[], position: vscode.Position, scope: 'function' | 'class'): CodeSymbol | undefined {
  return smallestContaining(symbols, position, scope === 'function' ? FUNCTION_KINDS : CLASS_KINDS);
}

export function callableAt(symbols: CodeSymbol[], position: vscode.Position): CodeSymbol | undefined {
  return symbolAt(symbols, position, 'function');
}

export async function availableScopes(document: vscode.TextDocument, position: vscode.Position, hasSelection: boolean): Promise<Scope[]> {
  const symbols = await documentSymbols(document);
  const scopes: Scope[] = ['line'];
  if (hasSelection) scopes.push('selection');
  if (symbolAt(symbols, position, 'function')) scopes.push('function');
  if (symbolAt(symbols, position, 'class')) scopes.push('class');
  scopes.push('file');
  return scopes;
}

export function symbolKindName(kind: vscode.SymbolKind): string {
  return vscode.SymbolKind[kind] ?? 'Symbol';
}
