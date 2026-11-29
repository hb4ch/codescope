import * as vscode from 'vscode';
import type { FlowDirection, FlowEdge, FlowNode, SourceRef, SourceTarget } from '../shared/types';
import { resolveScope, sourceLocation } from './context';
import { callableAt, documentSymbols, symbolKindName } from './symbols';

interface FlowBuild {
  target: SourceTarget;
  rootId: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  sources: SourceRef[];
  graph: string;
}

interface QueueEntry {
  item: vscode.CallHierarchyItem;
  nodeId: string;
  depth: number;
}

function itemKey(item: vscode.CallHierarchyItem): string {
  return `${item.uri.toString()}:${item.selectionRange.start.line}:${item.selectionRange.start.character}:${item.name}`;
}

export async function buildFlow(
  target: SourceTarget,
  direction: FlowDirection,
  cancellation: vscode.CancellationToken,
): Promise<FlowBuild> {
  const resolved = await resolveScope(target, 'function');
  const symbol = resolved.symbol!;
  let roots: vscode.CallHierarchyItem[] = [];
  try {
    roots = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>(
      'vscode.executePrepareCallHierarchy', resolved.document.uri, symbol.selectionRange.start,
    ) ?? [];
  } catch {
    roots = [];
  }
  const root = roots[0] ?? new vscode.CallHierarchyItem(
    symbol.kind, symbol.name, symbol.detail, resolved.document.uri, symbol.range, symbol.selectionRange,
  );
  const maxDepth = vscode.workspace.getConfiguration('codescope').get<number>('flowDepth', 2);
  const maxCalls = vscode.workspace.getConfiguration('codescope').get<number>('maxReferences', 12);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const edgeKeys = new Set<string>();
  const visited = new Set<string>([itemKey(root)]);
  const queue: QueueEntry[] = [{ item: root, nodeId: 'N1', depth: 0 }];

  const addNode = (item: vscode.CallHierarchyItem, depth: number): { nodeId: string; isNew: boolean } => {
    const existing = nodes.find((node) => node.uri === item.uri.toString()
      && node.range.start.line === item.selectionRange.start.line && node.name === item.name);
    if (existing) return { nodeId: existing.id, isNew: false };
    const nodeId = `N${nodes.length + 1}`;
    nodes.push({
      ...sourceLocation(item.uri, item.selectionRange),
      id: nodeId,
      name: item.name,
      kind: symbolKindName(item.kind),
      depth,
    });
    return { nodeId, isNew: true };
  };
  addNode(root, 0);

  while (queue.length > 0 && nodes.length < 24 && !cancellation.isCancellationRequested) {
    const current = queue.shift()!;
    if (current.depth >= maxDepth) continue;
    let related: vscode.CallHierarchyItem[] = [];
    try {
      if (direction === 'callers') {
        const calls = await vscode.commands.executeCommand<vscode.CallHierarchyIncomingCall[]>(
          'vscode.executeCallHierarchyIncomingCalls', current.item,
        ) ?? [];
        related = calls.map((call) => call.from);
      } else {
        const calls = await vscode.commands.executeCommand<vscode.CallHierarchyOutgoingCall[]>(
          'vscode.executeCallHierarchyOutgoingCalls', current.item,
        ) ?? [];
        related = calls.map((call) => call.to);
      }
    } catch {
      related = [];
    }

    if (direction === 'callers' && current.depth === 0 && related.length === 0) {
      related = await referenceCallers(resolved.document, symbol.selectionRange.start, maxCalls);
    }

    for (const item of related.slice(0, maxCalls)) {
      if (nodes.length >= 24) break;
      const { nodeId, isNew } = addNode(item, current.depth + 1);
      const from = direction === 'callers' ? nodeId : current.nodeId;
      const to = direction === 'callers' ? current.nodeId : nodeId;
      const edgeKey = `${from}->${to}`;
      if (!edgeKeys.has(edgeKey)) {
        edgeKeys.add(edgeKey);
        edges.push({ from, to });
      }
      const key = itemKey(item);
      if (isNew && !visited.has(key)) {
        visited.add(key);
        queue.push({ item, nodeId, depth: current.depth + 1 });
      }
    }
  }

  const sources: SourceRef[] = [];
  for (const node of nodes) {
    const document = await vscode.workspace.openTextDocument(vscode.Uri.parse(node.uri));
    const symbols = await documentSymbols(document);
    const position = new vscode.Position(node.range.start.line, node.range.start.character);
    const containing = callableAt(symbols, position);
    const range = containing?.range ?? new vscode.Range(position, position);
    const excerpt = document.getText(range).slice(0, 6_000);
    const sourceRange = containing?.range ?? new vscode.Range(position.line, 0, position.line, document.lineAt(position.line).text.length);
    sources.push({
      ...sourceLocation(document.uri, sourceRange),
      id: `S${sources.length + 1}`,
      reason: `${node.kind} · ${node.name}`,
      excerpt,
    });
  }

  const graph = JSON.stringify({
    direction,
    nodes: nodes.map((node, index) => ({
      id: node.id, name: node.name, kind: node.kind, file: node.path,
      lines: `${node.range.start.line + 1}–${node.range.end.line + 1}`,
      sourceId: sources[index]?.id,
    })),
    edges,
  });
  return { target: resolved.target, rootId: 'N1', nodes, edges, sources, graph };
}

async function referenceCallers(
  document: vscode.TextDocument,
  position: vscode.Position,
  limit: number,
): Promise<vscode.CallHierarchyItem[]> {
  try {
    const references = await vscode.commands.executeCommand<vscode.Location[]>(
      'vscode.executeReferenceProvider', document.uri, position,
    ) ?? [];
    const callers: vscode.CallHierarchyItem[] = [];
    const seen = new Set<string>();
    for (const reference of references.slice(0, limit * 2)) {
      const refDocument = await vscode.workspace.openTextDocument(reference.uri);
      const symbols = await documentSymbols(refDocument);
      const symbol = callableAt(symbols, reference.range.start);
      if (!symbol) continue;
      if (reference.uri.toString() === document.uri.toString() && symbol.selectionRange.start.isEqual(position)) continue;
      const key = `${reference.uri.toString()}:${symbol.selectionRange.start.line}:${symbol.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      callers.push(new vscode.CallHierarchyItem(
        symbol.kind, symbol.name, symbol.detail, reference.uri, symbol.range, symbol.selectionRange,
      ));
      if (callers.length >= limit) break;
    }
    return callers;
  } catch {
    return [];
  }
}
