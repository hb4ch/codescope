import { useState, type FormEvent, type KeyboardEvent } from 'react';
import type { DetailLevel, Explanation, PanelState, Scope } from '../../shared/types';
import { displayLines } from '../../shared/utils';
import { post } from '../vscode';
import { EmptyState, LoadingBlock, SectionLabel, SourceList, targetLocation } from '../components/Common';
import { Icon } from '../components/Icon';
import { Markdown } from '../components/Markdown';

const SCOPES: Array<{ id: Scope; label: string }> = [
  { id: 'line', label: 'Line' }, { id: 'selection', label: 'Selection' },
  { id: 'function', label: 'Function' }, { id: 'class', label: 'Class' }, { id: 'file', label: 'File' },
];

export function ExplainView({ state, scope, setScope, detail, setDetail }: {
  state: PanelState;
  scope: Scope;
  setScope: (scope: Scope) => void;
  detail: DetailLevel;
  setDetail: (detail: DetailLevel) => void;
}) {
  const [question, setQuestion] = useState('');
  const busy = state.activeRequest === 'explain' && state.status !== 'idle';
  const anyBusy = state.activeRequest !== null;
  const explanation = state.explanation;

  const submitFollowUp = (event: FormEvent) => {
    event.preventDefault();
    if (!question.trim() || !explanation || anyBusy) return;
    post({ type: 'requestFollowUp', question: question.trim(), explanationId: explanation.id });
    setQuestion('');
  };

  const followUpShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <div className="view-stack">
      <section className="card target-card">
        <div className="target-heading">
          <div className="file-identity">
            <span className="file-icon"><Icon name="code" /></span>
            <div><SectionLabel>Current code</SectionLabel><strong>{state.target?.path ?? 'No source file open'}</strong></div>
          </div>
          {state.target && <button className="icon-button" title="Open current code" aria-label="Open current code" onClick={() => post({ type: 'openSource', location: targetLocation(state.target!) })}><Icon name="arrow-up-right" /></button>}
        </div>
        {state.target && <div className="target-position">{state.target.hasSelection && state.target.selection ? displayLines(state.target.selection) : displayLines({ start: state.target.position, end: state.target.position })}</div>}
        <SectionLabel>Granularity</SectionLabel>
        <div className="scope-chips" role="group" aria-label="Explanation granularity">
          {SCOPES.map((item) => {
            const available = state.target?.availableScopes.includes(item.id) ?? item.id === 'file';
            return <button key={item.id} className={scope === item.id ? 'chip active' : 'chip'} disabled={!available || anyBusy} onClick={() => setScope(item.id)} aria-pressed={scope === item.id} title={available ? `Explain ${item.label.toLowerCase()}` : `No ${item.label.toLowerCase()} detected at the cursor`}>{item.label}</button>;
          })}
        </div>
        <div className="control-row">
          <div className="segmented" role="group" aria-label="Explanation depth">
            <button className={detail === 'quick' ? 'selected' : ''} onClick={() => setDetail('quick')} disabled={anyBusy}><Icon name="zap" />Quick</button>
            <button className={detail === 'deep' ? 'selected' : ''} onClick={() => setDetail('deep')} disabled={anyBusy}><Icon name="layers" />Deep</button>
          </div>
          {busy
            ? <button className="button secondary" onClick={() => post({ type: 'cancel' })}><Icon name="close" />Cancel</button>
            : <button className="button primary" disabled={!state.target || anyBusy} title={explanation ? 'Generate fresh notes with the selected scope and depth' : 'Explain the selected code'} onClick={() => post({ type: 'requestExplanation', scope, detail, regenerate: Boolean(explanation) })}><Icon name={explanation ? 'refresh' : 'sparkle'} />{explanation ? 'Regenerate' : 'Explain'}</button>}
        </div>
      </section>

      {busy && state.status !== 'idle' && !explanation?.markdown && <LoadingBlock status={state.status} />}

      {explanation ? (
        <article className="card answer-card">
          <div className="answer-heading">
            <div>
              <SectionLabel>{explanation.fromCache ? 'Cached explanation' : 'Reading notes'}</SectionLabel>
              <h2>{explanation.title}</h2>
              <div className="meta-row"><span>{explanation.scope}</span><span>·</span><span>{explanation.detail}</span>{explanation.modelName && <><span>·</span><span>{explanation.modelName}</span></>}</div>
            </div>
            <div className="answer-actions">
              {explanation.sources[0] && <button className="icon-button" title="Open explained code" aria-label="Open explained code" onClick={() => post({ type: 'openSource', location: explanation.sources[0]! })}><Icon name="go-to-file" /></button>}
              <button className={`icon-button ${explanation.pinned ? 'is-pinned' : ''}`} title={explanation.pinned ? 'Unpin explanation' : 'Pin explanation'} aria-label={explanation.pinned ? 'Unpin explanation' : 'Pin explanation'} onClick={() => post({ type: 'togglePin', id: explanation.id })}><Icon name={explanation.pinned ? 'pin' : 'pinned'} /></button>
            </div>
          </div>
          {explanation.markdown
            ? <Markdown content={explanation.markdown} sources={explanation.sources} />
            : !busy && <p className="muted">No explanation was generated. Review the message above and try again.</p>}
          {busy && explanation.markdown && <div className="streaming-indicator" role="status"><span />Writing…</div>}
          <SourceList sources={explanation.sources} />

          {explanation.followUps.map((followUp, index) => (
            <div className="follow-up" key={`${index}-${followUp.question}`}>
              <div className="question-bubble"><Icon name="account" /><div><SectionLabel>You asked</SectionLabel>{followUp.question}</div></div>
              {followUp.answer ? <Markdown content={followUp.answer} sources={explanation.sources} /> : busy && <div className="inline-thinking"><span />Thinking through your question…</div>}
            </div>
          ))}

          {explanation.markdown && (
            <form className="follow-up-form" onSubmit={submitFollowUp}>
              <label htmlFor="follow-up">Ask about this code</label>
              <div className="input-shell">
                <textarea id="follow-up" value={question} onChange={(event) => setQuestion(event.target.value)} onKeyDown={followUpShortcut} placeholder="Why is this check here?" rows={2} maxLength={2000} disabled={anyBusy} />
                <button className="send-button" type="submit" aria-label="Ask follow-up" title="Ask follow-up (Ctrl+Enter)" disabled={!question.trim() || anyBusy}><Icon name="send" /></button>
              </div>
              <span className="input-hint">Follow-ups keep the original source context.</span>
            </form>
          )}
        </article>
      ) : !busy && (
        <EmptyState icon="book" title="Understand code, one layer at a time">
          <p>Place your cursor in unfamiliar code, choose how much to read, and get a clear explanation with links back to the evidence.</p>
          <div className="benefit-row"><span><Icon name="comment-discussion" />Plain language</span><span><Icon name="references" />Real sources</span><span><Icon name="lock" />Read-only</span></div>
        </EmptyState>
      )}

      <History explanation={explanation} history={state.history} />
    </div>
  );
}

function History({ explanation, history }: { explanation: Explanation | null; history: Explanation[] }) {
  if (history.length === 0) return null;
  return (
    <details className="history-panel">
      <summary><span><Icon name="history" /> Reading history</span><span className="count-badge">{history.length}</span></summary>
      <div className="history-list">
        {history.map((item) => (
          <div className={`history-item ${explanation?.id === item.id ? 'current' : ''}`} key={item.id}>
            <button className="history-open" onClick={() => post({ type: 'selectExplanation', id: item.id })}>
              <span className="history-title">{item.pinned && <Icon name="pin" />}{item.title}</span>
              <span className="history-path">{item.target.path} · {new Date(item.createdAt).toLocaleDateString()}</span>
            </button>
            <button className="icon-button subtle" title={item.pinned ? 'Unpin' : 'Pin'} aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`} onClick={() => post({ type: 'togglePin', id: item.id })}><Icon name={item.pinned ? 'pin' : 'pinned'} /></button>
          </div>
        ))}
      </div>
    </details>
  );
}
