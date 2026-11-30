import { useEffect, useState } from 'react';
import type { DetailLevel, ExtensionMessage, FlowDirection, PanelState, ReadingView, Scope } from '../shared/types';
import { post, vscode } from './vscode';
import { Icon, Logo } from './components/Icon';
import { ExplainView } from './views/ExplainView';
import { FlowView } from './views/FlowView';
import { GuideView } from './views/GuideView';
import { WalkthroughView } from './views/WalkthroughView';

const VIEWS: Array<{ id: ReadingView; label: string; icon: string }> = [
  { id: 'explain', label: 'Explain', icon: 'comment-discussion' },
  { id: 'flow', label: 'Flow', icon: 'git-branch' },
  { id: 'guide', label: 'Guide', icon: 'map' },
  { id: 'walkthrough', label: 'Walkthrough', icon: 'route' },
];

export function App() {
  const [state, setState] = useState<PanelState | null>(null);
  const [view, setView] = useState<ReadingView>(() => vscode.getState()?.view ?? 'explain');
  const [scope, setScope] = useState<Scope>('line');
  const [detail, setDetail] = useState<DetailLevel>('quick');
  const [direction, setDirection] = useState<FlowDirection>('callees');

  useEffect(() => {
    const receive = (event: MessageEvent<ExtensionMessage>) => {
      const message = event.data;
      if (message.type === 'state') setState(message.state);
      if (message.type === 'revealView') changeView(message.view);
    };
    window.addEventListener('message', receive);
    post({ type: 'ready' });
    return () => window.removeEventListener('message', receive);
  }, []);

  useEffect(() => {
    if (!state?.target) return;
    setScope((current) => state.target!.availableScopes.includes(current)
      ? current : state.target!.hasSelection ? 'selection' : 'line');
  }, [state?.target?.uri, state?.target?.position.line, state?.target?.position.character, state?.target?.hasSelection]);

  useEffect(() => {
    if (state?.flow) setDirection(state.flow.direction);
  }, [state?.flow?.id]);

  const changeView = (next: ReadingView) => {
    setView(next);
    vscode.setState({ view: next });
  };

  if (!state) {
    return <div className="app-loading"><Logo /><strong>CodeScope</strong><span>Opening your reading companion…</span></div>;
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-row">
          <div className="brand"><Logo /><div><strong>CodeScope</strong><span>{state.workspaceName}</span></div></div>
          <div className="header-actions">
            <button className="language-button" onClick={() => post({ type: 'toggleLanguage' })} title="Generated language / 生成语言" aria-label={state.language === 'english' ? 'Output language: English. Switch to Simplified Chinese.' : '输出语言：简体中文。切换为英文。'}><Icon name="globe" /><span>{state.language === 'chinese' ? '中' : 'EN'}</span></button>
            <button className="model-button" onClick={() => post({ type: 'selectModel' })} title="Choose language model"><span className="model-status" /><span>{state.modelName}</span><Icon name="chevron-down" /></button>
          </div>
        </div>
        <nav className="view-tabs" role="tablist" aria-label="CodeScope views">
          {VIEWS.map((item) => (
            <button key={item.id} role="tab" aria-selected={view === item.id} className={view === item.id ? 'active' : ''} onClick={() => changeView(item.id)}>
              <Icon name={item.icon} /><span>{item.label}</span>{((item.id === 'guide' && state.guide) || (item.id === 'walkthrough' && state.walkthrough)) && <span className="tab-dot" />}
            </button>
          ))}
        </nav>
        <div className="line-notes-control">
          <span className="line-notes-label" title="Explain significant lines at the end of visible code. Hover a note for the full explanation."><Icon name="note" />Line notes</span>
          <span className="line-notes-status" title={state.lineNotes.path ?? 'Open a source file to use line notes'}>
            {state.lineNotes.status === 'loading' ? <><Icon name="loading" />Analyzing…</> : state.lineNotes.enabled && state.lineNotes.count > 0 ? `${state.lineNotes.count} notes` : state.lineNotes.enabled && state.lineNotes.status === 'ready' ? 'No notable lines' : ''}
          </span>
          {state.lineNotes.enabled && <button className="icon-button subtle line-notes-refresh" aria-label="Regenerate line notes" title="Regenerate notes for the visible code" disabled={state.activeRequest !== null || !state.lineNotes.path} onClick={() => post({ type: 'regenerateLineNotes' })}><Icon name="refresh" /></button>}
          <button
            className={`line-notes-switch ${state.lineNotes.enabled ? 'on' : ''}`}
            role="switch"
            aria-checked={state.lineNotes.enabled}
            aria-label="Show inline line explanations"
            title="Show or hide inline line explanations"
            disabled={state.activeRequest !== null && state.activeRequest !== 'lineNotes'}
            onClick={() => post({ type: 'toggleLineNotes' })}
          ><span /></button>
        </div>
      </header>

      {(state.error || state.notice) && (
        <div className={`banner ${state.error ? 'error' : 'notice'}`} role={state.error ? 'alert' : 'status'}>
          <Icon name={state.error ? 'error' : 'check'} />
          <span>{state.error ?? state.notice}</span>
          {state.error && state.canRetry && <button className="banner-retry" onClick={() => post({ type: 'retry' })}><Icon name="refresh" />Retry</button>}
          <button className="icon-button subtle" aria-label="Dismiss message" onClick={() => post({ type: 'dismissMessage' })}><Icon name="close" /></button>
        </div>
      )}

      <main className="content" role="tabpanel">
        {view === 'explain' && <ExplainView state={state} scope={scope} setScope={setScope} detail={detail} setDetail={setDetail} />}
        {view === 'flow' && <FlowView state={state} direction={direction} setDirection={setDirection} />}
        {view === 'guide' && <GuideView state={state} />}
        {view === 'walkthrough' && <WalkthroughView state={state} />}
      </main>

      <footer className="app-footer">
        <span><Icon name="shield" />Read-only · Source grounded</span>
        <button className="icon-button subtle" title="Clear local reading data" aria-label="Clear local reading data" onClick={() => post({ type: 'clearData' })}><Icon name="trash" /></button>
      </footer>
    </div>
  );
}
