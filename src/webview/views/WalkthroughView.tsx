import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { PanelState } from '../../shared/types';
import { displayLines } from '../../shared/utils';
import { EmptyState, LoadingBlock, SectionLabel, SourceList } from '../components/Common';
import { Icon } from '../components/Icon';
import { Markdown } from '../components/Markdown';
import { post } from '../vscode';

export function WalkthroughView({ state }: { state: PanelState }) {
  const walkthrough = state.walkthrough;
  const [composing, setComposing] = useState(!walkthrough);
  const [goal, setGoal] = useState('');
  const [branchGoal, setBranchGoal] = useState('');
  const busy = state.activeRequest === 'walkthrough' && state.status !== 'idle';
  const anyBusy = state.activeRequest !== null;
  const noWorkspace = state.workspaceName === 'No workspace';
  const finished = Boolean(walkthrough && walkthrough.currentStep >= walkthrough.steps.length);
  const step = walkthrough && !finished ? walkthrough.steps[walkthrough.currentStep] : undefined;
  const parent = state.walkthroughTrail[state.walkthroughTrail.length - 1];
  const examples = state.language === 'chinese'
    ? ['主启动流程是如何工作的？', '请求调度器是如何工作的？', '状态是如何持久化的？']
    : ['How does the main startup flow work?', 'How are requests scheduled?', 'How is state persisted?'];

  useEffect(() => {
    if (!walkthrough) setComposing(true);
    else setComposing(false);
    setBranchGoal('');
  }, [walkthrough?.id]);

  useEffect(() => setBranchGoal(''), [walkthrough?.currentStep]);

  const submitGoal = (event: FormEvent) => {
    event.preventDefault();
    if (goal.trim() && !anyBusy && !noWorkspace) post({ type: 'requestWalkthrough', goal: goal.trim() });
  };
  const goalKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };
  const submitBranch = (event: FormEvent) => {
    event.preventDefault();
    if (step && branchGoal.trim() && !anyBusy) {
      post({ type: 'requestWalkthrough', goal: branchGoal.trim(), fromStepId: step.id });
    }
  };

  const composer = (
    <form className="card walkthrough-composer" onSubmit={submitGoal}>
      <SectionLabel>Start with a question</SectionLabel>
      <label htmlFor="walkthrough-goal">What do you want to understand?</label>
      <div className="input-shell">
        <textarea
          id="walkthrough-goal"
          value={goal}
          maxLength={400}
          onChange={(event) => setGoal(event.target.value)}
          onKeyDown={goalKeyDown}
          placeholder="How does request scheduling work? / 请求调度如何工作？"
          disabled={anyBusy}
          autoFocus={!walkthrough}
        />
        <button className="send-button" type="submit" aria-label="Start walkthrough" title="Start walkthrough" disabled={anyBusy || noWorkspace || !goal.trim()}><Icon name="arrow-right" /></button>
      </div>
      <span className="input-hint">Ctrl / ⌘ + Enter · Up to 400 characters</span>
      <div className="walkthrough-examples" aria-label="Example goals">
        {examples.map((example) => <button type="button" key={example} disabled={anyBusy} onClick={() => setGoal(example)}>{example}</button>)}
      </div>
    </form>
  );

  return (
    <div className="view-stack walkthrough-view">
      {busy && <LoadingBlock status={state.status as Exclude<typeof state.status, 'idle'>} mode="walkthrough" />}
      {busy && <button className="button secondary full-width" onClick={() => post({ type: 'cancel' })}><Icon name="close" />Cancel walkthrough</button>}

      {!walkthrough && (
        <>
          <EmptyState icon="route" title="Follow a question through the code">
            <p>Trace the main flow or explore one interesting subsystem, with a verified source stop at every turn.</p>
            <div className="benefit-row"><span><Icon name="search" />Goal-based discovery</span><span><Icon name="references" />Verified links</span><span><Icon name="git-branch" />Deep dives</span></div>
          </EmptyState>
          {composer}
          {noWorkspace && <p className="inline-note"><Icon name="folder-open" />Open a workspace folder to start a walkthrough.</p>}
        </>
      )}

      {walkthrough && (
        <>
          <div className="walkthrough-topbar">
            <span className="walkthrough-position"><Icon name="route" />{finished ? 'Path complete' : `Step ${walkthrough.currentStep + 1} of ${walkthrough.steps.length}`}</span>
            <div className="walkthrough-actions">
              <button className="text-button" disabled={anyBusy} title="Regenerate this walkthrough with the same goal" onClick={() => post({ type: 'regenerateWalkthrough' })}><Icon name="refresh" />Regenerate</button>
              <button className="text-button" disabled={anyBusy} onClick={() => setComposing((current) => !current)}><Icon name={composing ? 'close' : 'add'} />{composing ? 'Keep current path' : 'New walkthrough'}</button>
            </div>
          </div>
          {composing && composer}

          {parent && (
            <button className="detour-return" disabled={anyBusy} onClick={() => post({ type: 'returnWalkthrough' })}>
              <Icon name="arrow-left" /><span><small>Back to the previous path</small><strong>{parent.title}</strong></span><Icon name="git-branch" />
            </button>
          )}

          <section className="walkthrough-hero">
            <div className="guide-kicker"><Icon name="compass" />{walkthrough.origin ? 'FOCUSED DETOUR' : 'GUIDED CODE WALKTHROUGH'}</div>
            <h1>{walkthrough.title}</h1>
            <p className="walkthrough-goal">“{walkthrough.goal}”</p>
            <Markdown content={walkthrough.overview} sources={walkthrough.sources} />
            <div className="guide-meta"><span>{walkthrough.steps.length} source stops</span><span>·</span><span>{walkthrough.filesExplored} files scanned</span><span>·</span><span>{walkthrough.modelName}</span></div>
          </section>

          <nav className="walkthrough-map" aria-label="Walkthrough steps">
            {walkthrough.steps.map((item, index) => (
              <button
                key={item.id}
                className={`${index === walkthrough.currentStep ? 'current' : ''} ${index < walkthrough.currentStep ? 'passed' : ''}`}
                aria-current={index === walkthrough.currentStep ? 'step' : undefined}
                disabled={anyBusy}
                onClick={() => post({ type: 'selectWalkthroughStep', index })}
              >
                <span className="walk-map-number">{index < walkthrough.currentStep ? <Icon name="check" /> : index + 1}</span>
                <span>{item.title}</span>
              </button>
            ))}
          </nav>

          {step && (
            <article className="walkthrough-step" key={step.id}>
              <div className="walk-step-heading">
                <span className="walk-step-number">{String(walkthrough.currentStep + 1).padStart(2, '0')}</span>
                <div><SectionLabel>Read this next</SectionLabel><h2>{step.title}</h2></div>
              </div>
              <button className="walk-source" disabled={anyBusy} onClick={() => post({ type: 'openSource', location: step.location })}>
                <span className="file-icon"><Icon name="file" /></span>
                <span><strong>{step.location.path}</strong><small>{displayLines(step.location.range)}</small></span>
                <Icon name="arrow-up-right" />
              </button>
              <div className="walk-focus"><Icon name="symbol-method" /><span>Keep your eye on</span><code>{step.focus}</code></div>
              <Markdown content={step.explanation} sources={walkthrough.sources} />
              {step.watchFor.length > 0 && (
                <section className="walk-watch">
                  <SectionLabel>What to notice in the source</SectionLabel>
                  <ul>{step.watchFor.map((item) => <li key={item}><Icon name="arrow-right" /><span>{item}</span></li>)}</ul>
                </section>
              )}

              <section className="walk-branches">
                <div className="section-heading"><div><SectionLabel>Follow your curiosity</SectionLabel><h3>Take a detour from this stop</h3></div><Icon name="git-branch" /></div>
                {step.branches.length > 0 && <div className="branch-suggestions">{step.branches.map((branch) => (
                  <button key={branch.id} disabled={anyBusy} onClick={() => post({ type: 'requestWalkthrough', goal: branch.goal, fromStepId: step.id })}>
                    <Icon name="git-branch" /><span>{branch.label}</span><Icon name="arrow-right" />
                  </button>
                ))}</div>}
                <form className="branch-form" onSubmit={submitBranch}>
                  <label htmlFor="branch-goal">Or ask your own question from this stop</label>
                  <div><input id="branch-goal" value={branchGoal} maxLength={400} disabled={anyBusy} onChange={(event) => setBranchGoal(event.target.value)} placeholder="What happens when…?" /><button className="button secondary" disabled={anyBusy || !branchGoal.trim()}><Icon name="arrow-right" />Explore</button></div>
                </form>
              </section>
            </article>
          )}

          {finished && (
            <section className="walkthrough-complete">
              <span className="complete-mark"><Icon name="check" /></span>
              <SectionLabel>End of the path</SectionLabel>
              <h2>You’ve traced the main flow.</h2>
              <p>Revisit any stop, take a detour, or begin with another question. Your place is saved in this workspace.</p>
              <div><button className="button secondary" disabled={anyBusy} onClick={() => post({ type: 'selectWalkthroughStep', index: walkthrough.steps.length - 1 })}><Icon name="arrow-left" />Review last stop</button><button className="button primary" disabled={anyBusy} onClick={() => setComposing(true)}><Icon name="add" />New question</button></div>
            </section>
          )}

          <div className="walkthrough-progress">
            <div><span>{finished ? 'All stops visited' : `Reading position · ${walkthrough.currentStep + 1}/${walkthrough.steps.length}`}</span><strong>{finished ? 100 : Math.round((walkthrough.currentStep + 1) / walkthrough.steps.length * 100)}%</strong></div>
            <div className="progress-track" role="progressbar" aria-label="Walkthrough reading position" aria-valuemin={0} aria-valuemax={100} aria-valuenow={finished ? 100 : Math.round((walkthrough.currentStep + 1) / walkthrough.steps.length * 100)}><span className="progress-fill" style={{ width: `${finished ? 100 : (walkthrough.currentStep + 1) / walkthrough.steps.length * 100}%` }} /></div>
          </div>

          {!finished && (
            <div className="walkthrough-navigation">
              <button className="button secondary" disabled={anyBusy || walkthrough.currentStep === 0} onClick={() => post({ type: 'selectWalkthroughStep', index: walkthrough.currentStep - 1 })}><Icon name="arrow-left" />Previous</button>
              <button className="button primary" disabled={anyBusy} onClick={() => post({ type: 'selectWalkthroughStep', index: walkthrough.currentStep + 1 })}>{walkthrough.currentStep === walkthrough.steps.length - 1 ? <><Icon name="check" />Finish walkthrough</> : <>Next stop<Icon name="arrow-right" /></>}</button>
            </div>
          )}
          <SourceList sources={walkthrough.sources} />
          <p className="guide-footnote"><Icon name="shield" />Only verified source ranges become stops. Model explanations still need your judgment.</p>
        </>
      )}
    </div>
  );
}
