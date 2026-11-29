import type { PanelState } from '../../shared/types';
import { post } from '../vscode';
import { EmptyState, LoadingBlock, SectionLabel, SourceList } from '../components/Common';
import { Icon } from '../components/Icon';
import { Markdown } from '../components/Markdown';

export function GuideView({ state }: { state: PanelState }) {
  const busy = state.activeRequest === 'guide' && state.status !== 'idle';
  const anyBusy = state.activeRequest !== null;
  const guide = state.guide;
  const completed = guide?.stops.filter((stop) => stop.completed).length ?? 0;
  const progress = guide ? Math.round(completed / guide.stops.length * 100) : 0;

  return (
    <div className="view-stack">
      {busy && state.status !== 'idle' && <LoadingBlock status={state.status} />}
      {busy && guide && <button className="button secondary full-width" onClick={() => post({ type: 'cancel' })}><Icon name="close" />Cancel guide</button>}
      {guide ? (
        <>
          <section className="guide-hero">
            <div className="guide-kicker"><Icon name="map" />YOUR READING GUIDE</div>
            <h1>{guide.title}</h1>
            <div className="guide-meta"><span>{guide.workspaceName}</span><span>·</span><span>{guide.stops.length} stops</span><span>·</span><span>{guide.modelName}</span></div>
            <Markdown content={guide.summary} sources={guide.sources} />
            <div className="guide-progress-heading"><span>{completed} of {guide.stops.length} complete</span><strong>{progress}%</strong></div>
            <div className="progress-track" role="progressbar" aria-label="Reading guide progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}><span className={`progress-fill progress-${Math.round(progress / 10) * 10}`} /></div>
          </section>

          <section className="reading-path">
            <div className="section-heading"><div><SectionLabel>A thoughtful order</SectionLabel><h2>Start here, then go deeper</h2></div><Icon name="route" /></div>
            {guide.stops.map((stop, index) => (
              <article className={`guide-stop ${stop.completed ? 'completed' : ''}`} key={stop.id}>
                <button className="stop-check" role="checkbox" aria-checked={stop.completed} aria-label={stop.completed ? `Mark ${stop.title} incomplete` : `Mark ${stop.title} complete`} onClick={() => post({ type: 'toggleGuideStop', id: stop.id })}>{stop.completed ? <Icon name="check" /> : <span>{index + 1}</span>}</button>
                <div className="stop-content">
                  <div className="stop-title-row"><h3>{stop.title}</h3>{stop.completed && <span className="done-label">Read</span>}</div>
                  {stop.goal && <p className="stop-goal">{stop.goal}</p>}
                  {stop.explanation && <Markdown content={stop.explanation} sources={guide.sources} />}
                  {stop.location
                    ? <button className="stop-source" onClick={() => post({ type: 'openSource', location: stop.location! })}><Icon name="file" /><span>{stop.location.path}</span><Icon name="arrow-up-right" /></button>
                    : <span className="unavailable-source"><Icon name="info" />No verified source link was supplied for this stop.</span>}
                </div>
              </article>
            ))}
          </section>

          <details className="card guide-detail">
            <summary><span><Icon name="symbol-namespace" /> Architecture at a glance</span><Icon name="chevron-right" /></summary>
            <Markdown content={guide.architecture} sources={guide.sources} />
          </details>

          {guide.concepts.length > 0 && (
            <section className="card concepts-card">
              <SectionLabel>Words worth knowing</SectionLabel>
              <h2>Key concepts</h2>
              <div className="concept-grid">
                {guide.concepts.map((concept) => <div className="concept" key={concept.term}><strong>{concept.term}</strong><p>{concept.explanation}</p></div>)}
              </div>
            </section>
          )}
          <SourceList sources={guide.sources} />
          <button className="button secondary full-width" disabled={anyBusy} onClick={() => post({ type: 'requestGuide' })}><Icon name="refresh" />Regenerate guide</button>
          <p className="guide-footnote"><Icon name="info" />This path is an evidence-based starting point, not a substitute for reading the code.</p>
        </>
      ) : !busy && (
        <>
          <EmptyState icon="map" title="A thoughtful way into the codebase">
            <p>Get a concise project brief and a guided reading path built from entry points, key modules, and project documentation.</p>
          </EmptyState>
          <div className="onboarding-preview" aria-hidden="true">
            <div><span>1</span><p><strong>Find the front door</strong><small>Entry points and startup flow</small></p></div>
            <div><span>2</span><p><strong>Learn the core ideas</strong><small>Modules, concepts, and boundaries</small></p></div>
            <div><span>3</span><p><strong>Read with purpose</strong><small>A practical path you can resume</small></p></div>
          </div>
        </>
      )}
      {!guide && <button className="button primary full-width generate-guide" disabled={(!busy && anyBusy) || state.workspaceName === 'No workspace'} onClick={() => busy ? post({ type: 'cancel' }) : post({ type: 'requestGuide' })}>{busy ? <><Icon name="close" />Cancel guide</> : <><Icon name="sparkle" />Create my reading guide</>}</button>}
      {!guide && state.workspaceName === 'No workspace' && <p className="inline-note"><Icon name="folder-open" />Open a workspace folder to create a guide.</p>}
    </div>
  );
}
