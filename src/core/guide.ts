import * as vscode from 'vscode';
import type { GuideConcept, GuideStop, PromptSection, ReadingGuide, SourceRef } from '../shared/types';
import { FriendlyError } from './errors';
import { isSensitivePath, readWorkspaceText, workspaceExcludeGlob } from './files';
import { documentSymbols } from './symbols';
import { sourceLocation } from './context';
import { clampText, id, stripCodeFence } from '../shared/utils';
import { GROUNDING_GUIDE } from './guidePrompt';

const SOURCE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|kts|cs|cpp|cc|c|h|hpp|rb|php|swift|scala|vue|svelte)$/i;
const MANIFEST_NAME = /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt|cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|makefile|composer\.json|gemfile|.*\.(?:sln|csproj|fsproj))$/i;
const ENTRY_NAME = /(?:^|\/)(?:main|index|app|application|server|client|cli|extension|program|manage|startup|mod|lib)\.[^/]+$/i;

export interface GuideBuild {
  workspaceName: string;
  sources: SourceRef[];
  instruction: string;
  sections: PromptSection[];
}

export async function buildGuideRequest(cancellation: vscode.CancellationToken): Promise<GuideBuild> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    throw new FriendlyError('Open a workspace folder before creating a codebase guide.');
  }
  const files = await vscode.workspace.findFiles('**/*', workspaceExcludeGlob(), 500);
  const candidates = files.filter((uri) => !isSensitivePath(uri.path)
    && (SOURCE_EXTENSION.test(uri.path) || MANIFEST_NAME.test(uri.path) || /(?:^|\/)readme(?:\.|\/|$)/i.test(uri.path)));
  if (candidates.length === 0) {
    throw new FriendlyError('No readable source or project documentation was found in this workspace.');
  }

  const readmes = candidates.filter((uri) => /(?:^|\/)readme(?:\.|\/|$)/i.test(uri.path)).slice(0, 1);
  const manifests = candidates.filter((uri) => MANIFEST_NAME.test(uri.path) && !readmes.includes(uri)).slice(0, 2);
  const sourceFiles = candidates
    .filter((uri) => SOURCE_EXTENSION.test(uri.path) && !/(?:test|spec|fixture|node_modules)/i.test(uri.path))
    .sort((a, b) => rankFile(a.path) - rankFile(b.path));
  const maxFiles = vscode.workspace.getConfiguration('codescope').get<number>('maxContextFiles', 10);
  const selected = [...readmes, ...manifests, ...sourceFiles].slice(0, Math.max(4, maxFiles));
  const sources: SourceRef[] = [];

  for (const uri of selected) {
    if (cancellation.isCancellationRequested) break;
    const text = await readWorkspaceText(uri, 18_000);
    if (!text) continue;
    let outline = '';
    if (SOURCE_EXTENSION.test(uri.path)) {
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        const symbols = await documentSymbols(document);
        outline = symbols.slice(0, 30).map((symbol) => `${vscode.SymbolKind[symbol.kind]} ${symbol.name}`).join('\n');
      } catch {
        outline = '';
      }
    }
    const lineCount = text.split('\n').length;
    const range = new vscode.Range(0, 0, Math.max(0, lineCount - 1), 0);
    sources.push({
      ...sourceLocation(uri, range),
      id: `S${sources.length + 1}`,
      reason: readmes.includes(uri) ? 'Project documentation' : manifests.includes(uri) ? 'Project manifest' : 'Likely entry point or key module',
      excerpt: `${outline ? `<symbol_outline>\n${outline}\n</symbol_outline>\n` : ''}${text}`,
    });
  }
  if (sources.length === 0) {
    throw new FriendlyError('Workspace files were too large, binary, or excluded by privacy settings. Adjust the exclusions and try again.');
  }

  const tree = candidates.slice(0, 260).map((uri) => vscode.workspace.asRelativePath(uri, false)).join('\n');
  const instruction = `You are CodeScope, creating a practical onboarding guide for a newcomer. ${GROUNDING_GUIDE}\nReturn only one valid JSON object with exactly these keys: title (string), summary (Markdown string), architecture (Markdown string), keyConcepts (array of {term, explanation}), readingPath (array of {title, goal, explanation, sourceId}). Create 5–8 reading stops. Each sourceId must be one of the supplied S# IDs and must point to the file that stop opens; never invent a path or ID. Prefer executable entry points and core modules over manifests. Explain why each stop matters and what the reader should notice. Keep the whole guide concise and evidence-based.`;
  const sections: PromptSection[] = [
    { essential: true, text: `<workspace_file_index>\n${tree}\n</workspace_file_index>` },
    ...sources.map((source, index) => ({
      id: source.id,
      essential: index === 0,
      text: `<source id="${source.id}" reason="${source.reason}" file="${source.path}">\n${source.excerpt}\n</source>`,
    })),
  ];
  return { workspaceName: folder.name, sources, instruction, sections };
}

function rankFile(path: string): number {
  let rank = 50;
  if (ENTRY_NAME.test(path)) rank -= 30;
  if (/(?:^|\/)(?:src|lib|app|cmd|server|client)\//i.test(path)) rank -= 10;
  if (/(?:index|main|extension)\.[cm]?[jt]sx?$/i.test(path)) rank -= 10;
  rank += Math.min(20, path.split('/').length);
  return rank;
}

export function parseGuide(
  raw: string,
  build: GuideBuild,
  modelName: string,
  usedSectionIds: string[],
): ReadingGuide {
  const cleaned = stripCodeFence(raw);
  let value: any;
  try {
    value = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        value = JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        value = undefined;
      }
    }
  }
  if (!value || typeof value !== 'object') {
    throw new FriendlyError('The model returned an unreadable guide. Try again or choose another model.');
  }

  const used = new Set(usedSectionIds);
  const sources = build.sources.filter((source) => used.has(source.id));
  const byId = new Map(sources.map((source) => [source.id, source]));
  const rawStops = Array.isArray(value.readingPath) ? value.readingPath : [];
  const stops: GuideStop[] = rawStops.slice(0, 10).flatMap((stop: any, index: number) => {
    const title = clampText(stop?.title, 160);
    if (!title) return [];
    const sourceId = typeof stop?.sourceId === 'string' && byId.has(stop.sourceId) ? stop.sourceId : undefined;
    const source = sourceId ? byId.get(sourceId) : undefined;
    return [{
      id: `stop-${index + 1}`,
      title,
      goal: clampText(stop?.goal, 600),
      explanation: clampText(stop?.explanation, 1_600),
      sourceId,
      location: source ? { uri: source.uri, path: source.path, range: source.range } : undefined,
      completed: false,
    }];
  });
  if (stops.length === 0) {
    throw new FriendlyError('The model did not create a usable reading path. Try again with another model.');
  }
  const concepts: GuideConcept[] = (Array.isArray(value.keyConcepts) ? value.keyConcepts : [])
    .slice(0, 8)
    .flatMap((concept: any) => {
      const term = clampText(concept?.term, 120);
      return term ? [{ term, explanation: clampText(concept.explanation, 600) }] : [];
    });
  return {
    id: id('guide'),
    title: clampText(value.title, 160) || `${build.workspaceName} reading guide`,
    summary: clampText(value.summary, 6_000),
    architecture: clampText(value.architecture, 8_000),
    concepts,
    stops,
    sources,
    createdAt: Date.now(),
    modelName,
    workspaceName: build.workspaceName,
  };
}
