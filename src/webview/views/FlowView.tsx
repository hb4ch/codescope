import type { FlowDirection, PanelState } from '../../shared/types';
import { displayLines } from '../../shared/utils';
import { post } from '../vscode';
import { EmptyState, LoadingBlock, SectionLabel, SourceList, targetLocation } from '../components/Common';
import { Icon } from '../components/Icon';
import { Markdown } from '../components/Markdown';

export function FlowView({ state, direction, setDirection }: {
  state: PanelState;
  direction: FlowDirection;
  setDirection: (direction: FlowDirection) => void;
}) {
  const busy = state.activeRequest === 'flow' && state.status !== 'idle';
  const anyBusy = state.activeRequest !== null;
  const flow = state.flow;
  return (
    <div className="view-stack">
      <section className="card flow-controls">
        <div className="file-identity">
          <span className="file-icon purple"><Icon name="git-branch" /></span>
          <div><SectionLabel>Trace from</SectionLabel><strong>{state.target?.path ?? 'No source file open'}</strong></div>
        </div>
        <p className="control-description">Follow the functions that lead into this code, or the work it calls next.</p>
        <div className="control-row">
          <div className="segmented" role="group" aria-label="Flow direction">
            <button className={direction === 'callers' ? 'selected' : ''} onClick={() => setDirection('callers')} disabled={anyBusy}><Icon name="arrow-left" />Callers</button>
            <button className={direction === 'callees' ? 'selected' : ''} onClick={() => setDirection('callees')} disabled={anyBusy}><Icon name="arrow-right" />Callees</button>
          </div>
          {busy
            ? <button className="button secondary" onClick={() => post({ type: 'cancel' })}><Icon name="close" />Cancel</button>
            : <button className="button primary" disabled={!state.target || anyBusy} title={flow ? 'Rebuild the flow with the selected direction' : 'Trace the current symbol'} onClick={() => post({ type: 'requestFlow', direction })}><Icon name={flow ? 'refresh' : 'git-branch'} />{flow ? 'Regenerate flow' : 'Trace flow'}</button>}
        </div>
      </section>

      {busy && state.status !== 'idle' && !flow && <LoadingBlock status={state.status} />}

      {flow ? (
        <>
          <section className="card flow-card">
            <div className="flow-summary">
              <div><SectionLabel>Static call flow</SectionLabel><h2>{flow.direction === 'callers' ? 'Who calls this code?' : 'What does this code call?'}</h2></div>
              <span className="count-badge">{flow.nodes.length} symbols</span>
            </div>
            <div className="flow-legend"><span className="legend-dot" />{flow.direction === 'callers' ? 'Read from callers toward the root' : 'Read from the root toward callees'}<span>·</span>{flow.edges.length} connections</div>
            <div className="flow-path">
              {flow.nodes.map((node) => (
                <button className={`flow-node depth-${Math.min(node.depth, 4)} ${node.id === flow.rootId ? 'root' : ''}`} key={node.id} onClick={() => post({ type: 'openSource', location: node })}>
                  <span className="flow-rail"><span className="flow-dot" /><span className="flow-line" /></span>
                  <span className="flow-node-content">
                    <span className="flow-step">{node.id === flow.rootId ? 'START HERE' : `STEP ${node.depth}`}<span>{node.kind}</span></span>
                    <strong>{node.name}</strong>
                    <span className="flow-location"><Icon name="file" />{node.path}<span>{displayLines(node.range)}</span></span>
                  </span>
                  <Icon name="arrow-up-right" />
                </button>
              ))}
            </div>
            {flow.edges.length === 0 && <div className="inline-note"><Icon name="info" />No static call relationships were found. The language provider may not support call hierarchy for this file.</div>}
          </section>
          <section className="card answer-card">
            <SectionLabel>Flow narrative</SectionLabel>
            {flow.markdown
              ? <Markdown content={flow.markdown} sources={flow.sources} />
              : busy && state.status !== 'idle' ? <LoadingBlock status={state.status} /> : <p className="muted">The source map is available even when an AI narrative is not.</p>}
            <SourceList sources={flow.sources} />
          </section>
        </>
      ) : !busy && (
        <EmptyState icon="git-branch" title="See the path, not just the function">
          <p>Place the cursor inside a function and trace its callers or callees. Every step opens the real source.</p>
          {state.target && <button className="text-button" onClick={() => post({ type: 'openSource', location: targetLocation(state.target!) })}>Open the current symbol <Icon name="arrow-right" /></button>}
        </EmptyState>
      )}
    </div>
  );
}
