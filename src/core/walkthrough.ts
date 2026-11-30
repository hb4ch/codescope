import * as vscode from 'vscode';
import type {
  PromptSection, SourceRef, Walkthrough, WalkthroughBranch, WalkthroughStep,
} from '../shared/types';
import { clampText, id, stripCodeFence } from '../shared/utils';
import { sourceLocation } from './context';
import { FriendlyError } from './errors';
import { isSensitivePath, readWorkspaceText, workspaceExcludeGlob } from './files';
import { GROUNDING_GUIDE } from './guidePrompt';
import { sourceSections } from './prompts';
import { documentSymbols, type CodeSymbol } from './symbols';

const SOURCE_GLOB = '**/*.{ts,tsx,js,jsx,mjs,cjs,py,rs,go,java,kt,kts,cs,cpp,cc,c,h,hpp,rb,php,swift,scala,vue,svelte}';
const SOURCE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|kts|cs|cpp|cc|c|h|hpp|rb|php|swift|scala|vue|svelte)$/i;
const STOP_WORDS = new Set([
  'about', 'after', 'before', 'code', 'codebase', 'does', 'explain', 'flow', 'from',
  'how', 'into', 'main', 'please', 'show', 'that', 'the', 'this', 'through', 'walk',
  'what', 'when', 'where', 'which', 'with', 'work', 'works', 'working',
]);
const MAX_INDEX_FILES = 1_200;
const MAX_FILES_TO_READ = 160;
const MAX_SOURCES = 24;

export interface WalkthroughFocus {
  goal: string;
  stepTitle: string;
  stepId: string;
  source: SourceRef;
}

export interface WalkthroughPlan {
  searchTerms: string[];
  fileHints: string[];
}

export interface WalkthroughPlanBuild {
  instruction: string;
  sections: PromptSection[];
  files: vscode.Uri[];
}

export interface WalkthroughBuild {
  workspaceName: string;
  goal: string;
  focus?: WalkthroughFocus;
  sources: SourceRef[];
  instruction: string;
  sections: PromptSection[];
  filesExplored: number;
}

interface Candidate {
  uri: vscode.Uri;
  score: number;
  text?: string;
}

export async function buildWalkthroughPlanRequest(
  goal: string,
  focus: WalkthroughFocus | undefined,
  cancellation: vscode.CancellationToken,
): Promise<WalkthroughPlanBuild> {
  const folder = requireWorkspace();
  const files = (await vscode.workspace.findFiles(SOURCE_GLOB, workspaceExcludeGlob(), MAX_INDEX_FILES, cancellation))
    .filter((uri) => !isSensitivePath(uri.path) && inWorkspace(uri, folder))
    .sort((a, b) => generalFileRank(a.path) - generalFileRank(b.path));
  if (files.length === 0) throw new FriendlyError('No readable source files were found in this workspace.');
  throwIfCancelled(cancellation);

  const literalTerms = goalTerms(goal);
  const indexed = [...files].sort((a, b) => pathScore(a.path, literalTerms) - pathScore(b.path, literalTerms)
    || generalFileRank(a.path) - generalFileRank(b.path));
  const tree = indexed.slice(0, 480).map((uri) => vscode.workspace.asRelativePath(uri, false)).join('\n');
  const focusText = focus
    ? `\nThis is a branch from “${focus.stepTitle}” in the walkthrough “${focus.goal}”. Its current source is ${focus.source.path}. Prefer evidence related to that source and the new goal.`
    : '';
  const instruction = `You plan bounded code discovery for CodeScope. Turn the reader's goal into precise repository search inputs. ${GROUNDING_GUIDE}
Return only one valid JSON object with exactly these keys: searchTerms (array of 4–8 strings) and fileHints (array of up to 5 strings). searchTerms must be likely identifiers, class/function names, or distinctive technical words in the source; include synonyms and terms needed immediately before and after the requested behavior. Do not use generic words such as code, main, flow, or works. fileHints must be exact paths copied from the supplied file index when visibly relevant, otherwise an empty array. Keep searchTerms in their likely source spelling, normally English identifiers, regardless of narrative language. Do not invent a path or claim to have read a file.${focusText}`;
  return {
    instruction,
    sections: [{
      id: 'S1', essential: true,
      text: `<walkthrough_goal>${goal}</walkthrough_goal>\n<workspace_file_index>\n${tree}\n</workspace_file_index>`,
    }],
    files,
  };
}

export function parseWalkthroughPlan(raw: string, goal: string): WalkthroughPlan {
  const value = parseJson(raw);
  const terms = Array.isArray(value?.searchTerms) ? value.searchTerms : [];
  const hints = Array.isArray(value?.fileHints) ? value.fileHints : [];
  const searchTerms = [...new Set([
    ...terms.flatMap((term: unknown) => typeof term === 'string' && /^[\p{L}\p{N}_.-]{2,64}$/u.test(term) ? [term] : []),
    ...goalTerms(goal),
  ])].slice(0, 10);
  if (searchTerms.length === 0) {
    throw new FriendlyError('The goal did not produce usable code-search terms. Name a feature, module, class, or function and try again.');
  }
  return {
    searchTerms,
    fileHints: [...new Set<string>(hints.filter((hint: unknown): hint is string => typeof hint === 'string'))].slice(0, 5),
  };
}

export async function buildWalkthroughRequest(
  goal: string,
  planBuild: WalkthroughPlanBuild,
  plan: WalkthroughPlan,
  focus: WalkthroughFocus | undefined,
  cancellation: vscode.CancellationToken,
): Promise<WalkthroughBuild> {
  const folder = requireWorkspace();
  const candidates = new Map<string, Candidate>();
  const addCandidate = (uri: vscode.Uri, score: number) => {
    if (!SOURCE_EXTENSION.test(uri.path) || isSensitivePath(uri.path) || !inWorkspace(uri, folder)) return;
    const key = uri.toString();
    const existing = candidates.get(key);
    if (existing) existing.score += score;
    else candidates.set(key, { uri, score });
  };

  if (focus) addCandidate(vscode.Uri.parse(focus.source.uri), 1_000);
  for (const uri of planBuild.files) {
    const relative = vscode.workspace.asRelativePath(uri, false);
    const pathMatches = pathScore(uri.path, plan.searchTerms);
    const exactHint = plan.fileHints.some((hint) => relative === hint || relative.endsWith(`/${hint}`));
    if (pathMatches > 0 || exactHint) addCandidate(uri, pathMatches + (exactHint ? 40 : 0));
  }

  const globSearches = plan.searchTerms.slice(0, 8).map(async (term) => {
    const safe = term.replace(/[^\p{L}\p{N}_.-]/gu, '');
    if (safe.length < 2) return;
    const matches = await vscode.workspace.findFiles(`**/*${safe}*`, workspaceExcludeGlob(), 30, cancellation);
    for (const uri of matches) addCandidate(uri, 55);
  });
  const hintSearches = plan.fileHints.map(async (hint) => {
    if (hint.length > 240 || hint.includes('..') || /[*?[\]{}]/.test(hint)) return;
    const relative = hint.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!relative || !SOURCE_EXTENSION.test(relative)) return;
    const matches = await vscode.workspace.findFiles(`**/${relative}`, workspaceExcludeGlob(), 5, cancellation);
    for (const uri of matches) addCandidate(uri, 40);
  });
  await Promise.all([...globSearches, ...hintSearches]);
  throwIfCancelled(cancellation);

  for (const term of plan.searchTerms.slice(0, 6)) {
    try {
      const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', term);
      for (const symbol of (symbols ?? []).slice(0, 8)) addCandidate(symbol.location.uri, 85);
    } catch {
      // Filename and content discovery remain available without a workspace symbol provider.
    }
    throwIfCancelled(cancellation);
  }

  const prioritized = [...candidates.values()].sort((a, b) => b.score - a.score);
  const selectedForReading = prioritized.slice(0, MAX_FILES_TO_READ);
  const selectedKeys = new Set(selectedForReading.map((candidate) => candidate.uri.toString()));
  for (const uri of planBuild.files) {
    if (selectedForReading.length >= MAX_FILES_TO_READ) break;
    if (!selectedKeys.has(uri.toString())) {
      selectedForReading.push({ uri, score: 0 });
      selectedKeys.add(uri.toString());
    }
  }
  if (focus && !selectedKeys.has(focus.source.uri)) {
    selectedForReading.unshift({ uri: vscode.Uri.parse(focus.source.uri), score: 1_000 });
  }

  const requiredTerms = goalTerms(goal);
  const nonProductionFocus = /(?:\btests?\b|\btesting\b|\bbenchmarks?\b|测试|基准)/i.test(goal);
  const rankWeight = nonProductionFocus ? 0.25 : 2;
  for (let start = 0; start < selectedForReading.length; start += 12) {
    await Promise.all(selectedForReading.slice(start, start + 12).map(async (candidate) => {
      const text = await readWorkspaceText(candidate.uri, 180_000);
      if (!text) return;
      candidate.text = text;
      candidate.score += contentScore(text, plan.searchTerms) + contentScore(text, requiredTerms) * 2;
      candidate.score -= generalFileRank(candidate.uri.path) * rankWeight;
    }));
    throwIfCancelled(cancellation);
  }

  const maxFiles = Math.min(16, Math.max(4, vscode.workspace.getConfiguration('codescope').get<number>('maxContextFiles', 10)));
  const matched = selectedForReading.filter((candidate) => candidate.text && (candidate.score > 12 || candidate.score >= 1_000));
  const relevant = (matched.length > 0 ? matched : selectedForReading.filter((candidate) => candidate.text))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFiles);
  if (relevant.length === 0) {
    throw new FriendlyError('The relevant files were binary, too large, or excluded by privacy settings. Try a more specific goal.');
  }

  const perFile: SourceRef[][] = [];
  for (const candidate of relevant) {
    perFile.push(await sourceUnits(candidate, plan.searchTerms, cancellation));
    throwIfCancelled(cancellation);
  }
  const sources: SourceRef[] = perFile.flatMap((units, fileIndex) => {
    const limit = fileIndex === 0 ? 5 : fileIndex === 1 ? 3 : 1;
    return units.slice(0, limit);
  }).slice(0, MAX_SOURCES).map((unit, index) => ({ ...unit, id: `S${index + 1}` }));
  if (sources.length === 0) throw new FriendlyError('No source excerpts could be prepared for this walkthrough.');

  const branchContext = focus
    ? `\nThis is a focused branch from “${focus.stepTitle}” in “${focus.goal}”. Answer the new goal without recreating the parent walkthrough.`
    : '';
  const instruction = `You are CodeScope, guiding a newcomer through code one verified stop at a time. ${GROUNDING_GUIDE}
Create an ordered walkthrough for the supplied goal. Follow the actual control or data flow from entry to outcome, not a generic file tour. Use implementation files for the path; use tests or benchmarks only to confirm behavior when no implementation is supplied, unless the goal specifically concerns them. Use 4–7 stops when evidence supports them; use fewer for a narrow question. Each stop must have a sourceId for the exact supplied symbol or excerpt it opens. Never invent calls, paths, source IDs, or missing links; if discovery found only part of the flow, state that boundary in overview.${branchContext}
Return only one valid JSON object with exactly these keys: title (string), overview (Markdown string), steps (array). Each step is {title, explanation, sourceId, focus, watchFor, branches}. explanation is concise Markdown teaching what happens, why it matters, and what changes hands. focus is a code identifier or short phrase already present in that source. watchFor is an array of 1–3 concrete conditions, identifiers, or invariants to inspect. branches is an array of 0–3 {label, goal} objects for useful deeper questions grounded in the supplied code; use an empty array when no branch is justified. Use only sourceId for navigation and do not put citations inside JSON strings.`;
  return {
    workspaceName: folder.name,
    goal,
    focus,
    sources,
    instruction,
    sections: [
      { essential: true, text: `<walkthrough_goal>${goal}</walkthrough_goal>` },
      ...sourceSections(sources),
    ],
    filesExplored: selectedForReading.filter((candidate) => candidate.text).length,
  };
}

export function parseWalkthrough(
  raw: string,
  build: WalkthroughBuild,
  modelName: string,
  usedSectionIds: string[],
): Walkthrough {
  const value = parseJson(raw);
  const used = new Set(usedSectionIds);
  const sources = build.sources.filter((source) => used.has(source.id));
  const byId = new Map(sources.map((source) => [source.id, source]));
  const rawSteps = Array.isArray(value?.steps) ? value.steps : [];
  const steps: WalkthroughStep[] = rawSteps.slice(0, 8).flatMap((step: any, index: number) => {
    const title = clampText(step?.title, 160);
    const explanation = clampText(step?.explanation, 4_000);
    const source = typeof step?.sourceId === 'string' ? byId.get(step.sourceId) : undefined;
    if (!title || !explanation || !source) return [];
    const branches: WalkthroughBranch[] = (Array.isArray(step?.branches) ? step.branches : [])
      .slice(0, 3)
      .flatMap((branch: any, branchIndex: number) => {
        const label = clampText(branch?.label, 80);
        const goal = clampText(branch?.goal, 400);
        return label && goal ? [{ id: `branch-${index + 1}-${branchIndex + 1}`, label, goal }] : [];
      });
    return [{
      id: `walk-step-${index + 1}`,
      title,
      explanation,
      sourceId: source.id,
      location: { uri: source.uri, path: source.path, range: source.range },
      focus: clampText(step?.focus, 140) || source.reason,
      watchFor: (Array.isArray(step?.watchFor) ? step.watchFor : [])
        .slice(0, 3).flatMap((item: unknown) => {
          const text = clampText(item, 300);
          return text ? [text] : [];
        }),
      branches,
    }];
  });
  if (steps.length === 0) {
    throw new FriendlyError('The model did not produce a source-verified walkthrough. Try again or choose another model.');
  }
  return {
    id: id('walkthrough'),
    goal: build.goal,
    title: clampText(value?.title, 180) || build.goal,
    overview: clampText(value?.overview, 5_000),
    steps,
    sources,
    currentStep: 0,
    createdAt: Date.now(),
    modelName,
    workspaceName: build.workspaceName,
    filesExplored: build.filesExplored,
    origin: build.focus ? { goal: build.focus.goal, stepTitle: build.focus.stepTitle, stepId: build.focus.stepId } : undefined,
  };
}

async function sourceUnits(
  candidate: Candidate,
  terms: string[],
  cancellation: vscode.CancellationToken,
): Promise<SourceRef[]> {
  const text = candidate.text!;
  const uri = candidate.uri;
  let symbols: CodeSymbol[] = [];
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    symbols = flattenSymbols(await documentSymbols(document));
  } catch {
    symbols = [];
  }
  throwIfCancelled(cancellation);
  const outline = symbols.slice(0, 100)
    .map((symbol) => `${symbol.name} (${vscode.SymbolKind[symbol.kind]}) · line ${symbol.selectionRange.start.line + 1}`)
    .join('\n');
  const callable = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor]);
  const ranked = symbols.flatMap((symbol) => {
    const excerpt = textForRange(text, symbol.range).slice(0, 16_000);
    const nameScore = contentScore(symbol.name, terms) * 5;
    const score = nameScore + contentScore(excerpt, terms) + (callable.has(symbol.kind) ? 5 : 0);
    const hasChildren = symbol.children.length > 0;
    return score > 0 && (!hasChildren || nameScore > 0) ? [{ symbol, excerpt, score }] : [];
  }).sort((a, b) => b.score - a.score).slice(0, 5);
  const units: SourceRef[] = ranked.map(({ symbol, excerpt }) => ({
    ...sourceLocation(uri, symbol.range),
    id: '',
    reason: symbol.name,
    excerpt: `${outline ? `<symbol_outline>\n${outline}\n</symbol_outline>\n` : ''}${excerpt}`,
  }));
  const covered = new Set(ranked.map(({ symbol }) => symbol.selectionRange.start.line));
  for (const fallback of fallbackUnits(text, terms)) {
    if (units.length >= 5) break;
    if ([...covered].some((line) => Math.abs(line - fallback.range.start.line) < 8)) continue;
    units.push({ ...sourceLocation(uri, fallback.range), id: '', reason: fallback.reason, excerpt: `${outline ? `<symbol_outline>\n${outline}\n</symbol_outline>\n` : ''}${fallback.excerpt}` });
    covered.add(fallback.range.start.line);
  }
  if (units.length === 0) {
    const lineCount = text.split('\n').length;
    units.push({
      ...sourceLocation(uri, new vscode.Range(0, 0, Math.min(lineCount - 1, 220), 0)),
      id: '', reason: 'Relevant file', excerpt: `${outline ? `<symbol_outline>\n${outline}\n</symbol_outline>\n` : ''}${text.slice(0, 18_000)}`,
    });
  }
  return units;
}

function fallbackUnits(text: string, terms: string[]): Array<{ range: vscode.Range; reason: string; excerpt: string }> {
  const lines = text.split('\n');
  const matches = lines.flatMap((line, index) => {
    const lineScore = contentScore(line, terms);
    if (!lineScore) return [];
    const directDefinition = line.match(/\b(?:async\s+)?(?:def|function|class|func|interface|struct|enum|trait|impl)\s+[\w~]+/);
    const enclosing = directDefinition ? index : enclosingPythonDefinition(lines, index);
    const target = enclosing ?? index;
    const definition = lines[target]?.match(/\b(?:async\s+)?(?:def|function|class|func|interface|struct|enum|trait|impl)\s+[\w~]+/);
    return [{
      index: target,
      score: lineScore + (directDefinition ? 40 : enclosing !== undefined ? 12 : 0),
      reason: definition?.[0].trim() ?? `Match near line ${index + 1}`,
      explicit: directDefinition ? identifierScore(directDefinition[0], terms) : 0,
    }];
  });
  const unique = new Map<number, { index: number; score: number; reason: string; explicit: number }>();
  for (const match of matches) {
    const existing = unique.get(match.index);
    if (existing) {
      existing.score += Math.min(match.score, 12);
      existing.explicit = Math.max(existing.explicit, match.explicit);
    } else unique.set(match.index, match);
  }
  const ranked = [...unique.values()].sort((a, b) => b.score - a.score);
  const selected = ranked.slice(0, 3);
  const explicit = ranked.filter((match) => match.explicit > 0)
    .sort((a, b) => b.explicit - a.explicit || b.score - a.score);
  for (const match of explicit) {
    if (selected.length >= 8) break;
    if (!selected.some((item) => item.index === match.index)) selected.push(match);
  }
  return selected.map(({ index, reason }) => {
    const pythonDefinition = lines[index]?.match(/^(\s*)(?:async\s+)?(?:def|class)\s+[\w~]+/);
    let start = Math.max(0, index - 8);
    let end = Math.min(lines.length - 1, index + 85);
    if (pythonDefinition) {
      const indentation = pythonDefinition[1]!.length;
      const isClass = /^\s*class\s/.test(lines[index]!);
      start = index;
      end = Math.min(lines.length - 1, index + (isClass ? 220 : 700));
      let signatureDepth = bracketDelta(lines[index]!);
      let inSignature = signatureDepth > 0 || !lines[index]!.trimEnd().endsWith(':');
      for (let cursor = index + 1; cursor <= end; cursor += 1) {
        const line = lines[cursor]!;
        if (inSignature) {
          signatureDepth += bracketDelta(line);
          if (signatureDepth <= 0 && line.trimEnd().endsWith(':')) inSignature = false;
          continue;
        }
        if (!line.trim() || line.trimStart().startsWith('#')) continue;
        if (line.length - line.trimStart().length <= indentation) {
          end = cursor - 1;
          break;
        }
      }
    }
    const excerpt = lines.slice(start, end + 1).join('\n');
    return {
      range: new vscode.Range(start, 0, end, lines[end]?.length ?? 0),
      reason,
      excerpt: excerpt.length > 16_000 ? `${excerpt.slice(0, 16_000)}\n… [truncated by CodeScope]` : excerpt,
    };
  });
}

function bracketDelta(line: string): number {
  const opens = line.match(/[([{]/g)?.length ?? 0;
  const closes = line.match(/[)\]}]/g)?.length ?? 0;
  return opens - closes;
}

function enclosingPythonDefinition(lines: string[], index: number): number | undefined {
  const line = lines[index]!;
  const indentation = line.length - line.trimStart().length;
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    const match = lines[cursor]!.match(/^(\s*)(?:async\s+)?(?:def|class)\s+[\w~]+/);
    if (match && (cursor === index || match[1]!.length < indentation)) return cursor;
  }
  return undefined;
}

function flattenSymbols(symbols: CodeSymbol[]): CodeSymbol[] {
  return symbols.flatMap((symbol) => [symbol, ...flattenSymbols(symbol.children)]);
}

function textForRange(text: string, range: vscode.Range): string {
  const lines = text.split('\n');
  return lines.slice(range.start.line, range.end.line + 1).join('\n');
}

function goalTerms(goal: string): string[] {
  const words = goal.match(/[A-Za-z_][A-Za-z0-9_.-]{2,63}/g) ?? [];
  return [...new Set(words.filter((word) => !STOP_WORDS.has(word.toLowerCase())))].slice(0, 8);
}

function pathScore(path: string, terms: string[]): number {
  const normalized = path.toLowerCase();
  const basename = normalized.split('/').pop() ?? normalized;
  return terms.reduce((score, term) => {
    const needle = stem(term);
    return score + (basename.includes(needle) ? 34 : normalized.includes(needle) ? 20 : 0);
  }, 0);
}

function identifierScore(text: string, terms: string[]): number {
  const normalized = text.toLowerCase();
  return terms.reduce((score, term) => normalized.includes(stem(term))
    ? score + Math.min(30, Math.max(4, term.length * 2)) : score, 0);
}

function contentScore(text: string, terms: string[]): number {
  const normalized = text.toLowerCase();
  return terms.reduce((score, term) => {
    const needle = stem(term);
    if (!needle || !normalized.includes(needle)) return score;
    const occurrences = normalized.split(needle).length - 1;
    return score + Math.min(occurrences, 6) * 3;
  }, 0);
}

function stem(term: string): string {
  const lower = term.toLowerCase();
  if (/^[ -~]+$/.test(lower) && lower.length > 5) return lower.replace(/(?:ing|ers|er|ed|s)$/, '');
  return lower;
}

function generalFileRank(path: string): number {
  const normalized = path.toLowerCase();
  let rank = Math.min(24, normalized.split('/').length * 2);
  if (/(?:^|\/)(?:test|tests|testing|spec|fixtures?|examples?|benchmarks?|docs?)(?:\/|\.)/.test(normalized)) rank += 90;
  if (/(?:generated|snapshot|mock|stub)/.test(normalized)) rank += 45;
  if (/(?:^|\/)(?:src|lib|app|pkg|cmd|core|server)(?:\/|$)/.test(normalized)) rank -= 12;
  if (/(?:^|\/)(?:core|scheduler|server|engine|processor|controller|service|manager|runtime)\.[^/]+$/.test(normalized)) rank -= 18;
  return rank;
}

function requireWorkspace(): vscode.WorkspaceFolder {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new FriendlyError('Open a workspace folder before starting a walkthrough.');
  return folder;
}

function inWorkspace(uri: vscode.Uri, folder: vscode.WorkspaceFolder): boolean {
  return vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === folder.uri.toString();
}

function throwIfCancelled(cancellation: vscode.CancellationToken): void {
  if (cancellation.isCancellationRequested) throw new vscode.CancellationError();
}

function parseJson(raw: string): any {
  const cleaned = stripCodeFence(raw);
  try {
    const value = JSON.parse(cleaned);
    if (value && typeof value === 'object') return value;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const value = JSON.parse(cleaned.slice(start, end + 1));
        if (value && typeof value === 'object') return value;
      } catch {
        // The caller reports one consistent unreadable-response error.
      }
    }
  }
  throw new FriendlyError('The model returned an unreadable walkthrough. Try again or choose another model.');
}
