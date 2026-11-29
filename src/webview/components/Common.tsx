import type { ReactNode } from 'react';
import type { RequestStatus, SourceLocation, SourceRef, SourceTarget } from '../../shared/types';
import { displayLines } from '../../shared/utils';
import { post } from '../vscode';
import { Icon } from './Icon';

export function targetLocation(target: SourceTarget): SourceLocation {
  const range = target.selection ?? { start: target.position, end: target.position };
  return { uri: target.uri, path: target.path, range };
}

export function SourceButton({ source, compact = false }: { source: SourceLocation & { reason?: string }; compact?: boolean }) {
  return (
    <button className={`source-button ${compact ? 'compact' : ''}`} onClick={() => post({ type: 'openSource', location: source })}>
      <Icon name="file" />
      <span className="source-copy">
        <span className="source-path">{source.path}</span>
        <span className="source-lines">{source.reason ? `${source.reason} · ` : ''}{displayLines(source.range)}</span>
      </span>
      <Icon name="arrow-right" />
    </button>
  );
}

export function SourceList({ sources }: { sources: SourceRef[] }) {
  if (sources.length === 0) return null;
  return (
    <details className="source-list">
      <summary><span><Icon name="references" /> Context used</span><span className="count-badge">{sources.length}</span></summary>
      <div className="source-list-body">
        <p>Only these supplied source locations can support citations.</p>
        {sources.map((source) => <SourceButton key={source.id} source={source} compact />)}
      </div>
    </details>
  );
}

const STATUS_COPY: Record<Exclude<RequestStatus, 'idle'>, { title: string; detail: string }> = {
  collecting: { title: 'Finding the right context', detail: 'Reading symbols and nearby source, without sending the whole repository.' },
  waiting: { title: 'Thinking through the code', detail: 'Connecting the evidence into a clear explanation.' },
  streaming: { title: 'Writing your reading notes', detail: 'The answer will appear here as it streams.' },
};

const WALKTHROUGH_STATUS_COPY: Record<Exclude<RequestStatus, 'idle'>, { title: string; detail: string }> = {
  collecting: { title: 'Mapping your question to the code', detail: 'Searching a bounded set of files and symbols, then checking every source range.' },
  waiting: { title: 'Planning a clear path', detail: 'Connecting the evidence into an ordered walkthrough, without guessing missing links.' },
  streaming: { title: 'Preparing your guided stops', detail: 'Writing focused notes and useful detours for each verified source location.' },
};

export function LoadingBlock({ status, mode = 'explanation' }: { status: Exclude<RequestStatus, 'idle'>; mode?: 'explanation' | 'walkthrough' }) {
  const copy = (mode === 'walkthrough' ? WALKTHROUGH_STATUS_COPY : STATUS_COPY)[status];
  return (
    <div className="loading-block" role="status">
      <div className="loading-orbit"><span /><span /><span /></div>
      <div><strong>{copy.title}</strong><p>{copy.detail}</p></div>
      <div className="skeleton-lines" aria-hidden="true"><span /><span /><span /></div>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: string; title: string; children: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon name={icon} /></div>
      <h2>{title}</h2>
      <div className="empty-copy">{children}</div>
    </div>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="section-label">{children}</div>;
}
