import type { RangeData } from './types';

export function id(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function clampText(value: unknown, maxLength = 12_000): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function rangeFromLines(startLine: number, endLine: number): RangeData {
  return {
    start: { line: Math.max(0, startLine), character: 0 },
    end: { line: Math.max(0, endLine), character: 0 },
  };
}

export function displayLines(range: RangeData): string {
  const start = range.start.line + 1;
  const end = Math.max(start, range.end.line + (range.end.character > 0 ? 1 : 0));
  return start === end ? `Line ${start}` : `Lines ${start}–${end}`;
}

export function stripCodeFence(value: string): string {
  const trimmed = value.trim();
  const fence = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fence?.[1]?.trim() ?? trimmed;
}

export function safeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.name === 'CancelledError') {
    return 'Request cancelled.';
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}
