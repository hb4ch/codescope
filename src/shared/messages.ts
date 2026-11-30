import type { SourceLocation, WebviewMessage } from './types';

const SCOPES = new Set(['line', 'selection', 'function', 'class', 'file']);
const DETAILS = new Set(['quick', 'deep']);
const DIRECTIONS = new Set(['callers', 'callees']);

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object');
}

function validLocation(value: unknown): boolean {
  if (!record(value) || typeof value.uri !== 'string' || typeof value.path !== 'string' || !record(value.range)) return false;
  const start = value.range.start;
  const end = value.range.end;
  return record(start) && record(end)
    && typeof start.line === 'number' && typeof start.character === 'number'
    && typeof end.line === 'number' && typeof end.character === 'number';
}

export function parseWebviewMessage(value: unknown): WebviewMessage | undefined {
  if (!record(value) || typeof value.type !== 'string') return undefined;
  switch (value.type) {
    case 'ready':
    case 'requestGuide':
    case 'regenerateWalkthrough':
    case 'toggleLineNotes':
    case 'regenerateLineNotes':
    case 'retry':
    case 'returnWalkthrough':
    case 'toggleLanguage':
    case 'cancel':
    case 'selectModel':
    case 'clearData':
    case 'dismissMessage':
      return { type: value.type };
    case 'requestExplanation':
      return typeof value.scope === 'string' && SCOPES.has(value.scope)
        && typeof value.detail === 'string' && DETAILS.has(value.detail)
        ? { type: value.type, scope: value.scope as 'line', detail: value.detail as 'quick', regenerate: value.regenerate === true } : undefined;
    case 'requestFlow':
      return typeof value.direction === 'string' && DIRECTIONS.has(value.direction)
        ? { type: value.type, direction: value.direction as 'callers' } : undefined;
    case 'requestWalkthrough':
      return typeof value.goal === 'string' && (value.fromStepId === undefined || typeof value.fromStepId === 'string')
        ? { type: value.type, goal: value.goal, fromStepId: value.fromStepId as string | undefined } : undefined;
    case 'selectWalkthroughStep':
      return typeof value.index === 'number' && Number.isInteger(value.index)
        ? { type: value.type, index: value.index } : undefined;
    case 'requestFollowUp':
      return typeof value.question === 'string' && typeof value.explanationId === 'string'
        ? { type: value.type, question: value.question, explanationId: value.explanationId } : undefined;
    case 'selectExplanation':
    case 'togglePin':
    case 'toggleGuideStop':
      return typeof value.id === 'string' ? { type: value.type, id: value.id } : undefined;
    case 'openSource':
      return validLocation(value.location)
        ? { type: value.type, location: value.location as unknown as SourceLocation } : undefined;
    default:
      return undefined;
  }
}
