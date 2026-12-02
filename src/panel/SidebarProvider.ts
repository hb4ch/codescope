import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { cleanCitations, collectExplanationContext, createTarget, targetFromEditor } from '../core/context';
import { FriendlyError, userFacingError } from '../core/errors';
import { isSensitivePath, supportedEditor } from '../core/files';
import { buildFlow } from '../core/flow';
import { buildGuideRequest, parseGuide } from '../core/guide';
import { buildLineNotesRequest, parseLineNotes } from '../core/lineNotes';
import {
  buildWalkthroughPlanRequest, buildWalkthroughRequest, parseWalkthrough, parseWalkthroughPlan,
  type WalkthroughFocus,
} from '../core/walkthrough';
import { explanationPrompt, flowPrompt, followUpPrompt } from '../core/prompts';
import { explanationCacheKey, ReadingStore } from '../core/store';
import { fromRangeData } from '../core/symbols';
import { LineNotesDecorations, lineNotesCacheKey } from '../editor/LineNotesDecorations';
import { ModelService } from '../model/ModelService';
import { parseWebviewMessage } from '../shared/messages';
import type {
  DetailLevel, Explanation, FlowDirection, FlowResult, OutputLanguage, PanelState, ReadingGuide,
  ReadingView, RequestKind, RequestStatus, Scope, SourceLocation, SourceTarget, Walkthrough, WebviewMessage,
} from '../shared/types';
import { id } from '../shared/utils';

interface ActiveRequest {
  serial: number;
  cancellation: vscode.CancellationTokenSource;
}

export class SidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = 'codescope.sidebar';

  private view: vscode.WebviewView | undefined;
  private target: SourceTarget | null = null;
  private explanation: Explanation | null = null;
  private flow: FlowResult | null = null;
  private guide: ReadingGuide | null;
  private walkthrough: Walkthrough | null;
  private walkthroughTrail: Walkthrough[];
  private activeRequest: ActiveRequest | undefined;
  private activeKind: RequestKind | null = null;
  private retryAction: (() => Promise<void>) | null = null;
  private status: RequestStatus = 'idle';
  private modelName: string;
  private language: OutputLanguage;
  private error: string | null = null;
  private notice: string | null = null;
  private requestSerial = 0;
  private targetSerial = 0;
  private pendingView: ReadingView | undefined;
  private highlightTimer: NodeJS.Timeout | undefined;
  private lineNotesTimer: NodeJS.Timeout | undefined;
  private pendingLineNotesEditor: vscode.TextEditor | undefined;
  private lineNotesRefreshPending = false;
  private lineNotesEnabled: boolean;
  private lineNotesStatus: 'idle' | 'loading' | 'ready' = 'idle';
  private lineNotesCount = 0;
  private lineNotesPath: string | null = null;
  private readonly lineNotes = new LineNotesDecorations();
  private readonly highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly models: ModelService,
    private readonly store: ReadingStore,
  ) {
    this.guide = store.guide;
    this.walkthrough = store.walkthrough;
    this.walkthroughTrail = store.walkthroughTrail;
    this.modelName = models.configuredLabel;
    this.language = configuredOutputLanguage();
    this.lineNotesEnabled = vscode.workspace.getConfiguration('codescope').get<boolean>('lineNotes.enabled', false);
    this.lineNotesPath = vscode.window.activeTextEditor ? vscode.workspace.asRelativePath(vscode.window.activeTextEditor.document.uri, false) : null;
    void this.updateTarget(vscode.window.activeTextEditor);
    this.scheduleLineNotes(vscode.window.activeTextEditor);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    view.webview.html = this.html(view.webview);
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
    view.webview.onDidReceiveMessage((raw) => {
      const message = parseWebviewMessage(raw);
      if (message) void this.handleMessage(message);
    });
  }

  async updateTarget(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!supportedEditor(editor)) return;
    const serial = ++this.targetSerial;
    try {
      const target = await targetFromEditor(editor);
      if (serial !== this.targetSerial) return;
      this.target = target;
      this.emit();
    } catch {
      return;
    }
  }

  modelPreferenceChanged(): void {
    this.modelName = this.models.configuredLabel;
    if (this.activeKind === 'lineNotes') this.cancel(false);
    this.lineNotes.clear();
    this.lineNotesCount = 0;
    this.scheduleLineNotes(vscode.window.activeTextEditor);
    this.emit();
  }

  languagePreferenceChanged(): void {
    this.language = configuredOutputLanguage();
    if (this.activeKind === 'lineNotes') this.cancel(false);
    this.lineNotes.clear();
    this.lineNotesCount = 0;
    this.scheduleLineNotes(vscode.window.activeTextEditor);
    this.emit();
  }

  async toggleLanguage(): Promise<void> {
    this.language = this.language === 'english' ? 'chinese' : 'english';
    await vscode.workspace.getConfiguration('codescope').update(
      'language', this.language, vscode.ConfigurationTarget.Global,
    );
    this.notice = this.language === 'chinese' ? '新内容将使用简体中文。' : 'New content will be generated in English.';
    this.emit();
  }

  async toggleLineNotes(): Promise<void> {
    this.lineNotesEnabled = !this.lineNotesEnabled;
    await vscode.workspace.getConfiguration('codescope').update(
      'lineNotes.enabled', this.lineNotesEnabled, vscode.ConfigurationTarget.Global,
    );
    if (!this.lineNotesEnabled) {
      if (this.activeKind === 'lineNotes') this.cancel(false);
      this.lineNotes.hideAll();
      this.lineNotesStatus = 'idle';
      this.lineNotesCount = 0;
    } else {
      this.scheduleLineNotes(vscode.window.activeTextEditor);
    }
    this.emit();
  }

  lineNotesPreferenceChanged(): void {
    const enabled = vscode.workspace.getConfiguration('codescope').get<boolean>('lineNotes.enabled', false);
    if (enabled === this.lineNotesEnabled) return;
    this.lineNotesEnabled = enabled;
    if (!enabled) {
      if (this.activeKind === 'lineNotes') this.cancel(false);
      this.lineNotes.hideAll();
      this.lineNotesStatus = 'idle';
      this.lineNotesCount = 0;
    } else {
      this.scheduleLineNotes(vscode.window.activeTextEditor);
    }
    this.emit();
  }

  async regenerateLineNotes(): Promise<void> {
    if (!this.lineNotesEnabled) {
      this.fail('Enable Line notes before regenerating them.');
      return;
    }
    if (this.activeRequest) {
      this.fail('Wait for the current request to finish before regenerating line notes.');
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (!supportedEditor(editor)) {
      this.fail('Open a source file to generate line notes.');
      return;
    }
    await this.refreshLineNotes(editor, true);
  }

  scheduleLineNotes(editor: vscode.TextEditor | undefined): void {
    if (!this.lineNotesEnabled || !supportedEditor(editor)) return;
    this.pendingLineNotesEditor = editor;
    this.lineNotesPath = vscode.workspace.asRelativePath(editor.document.uri, false);
    if (this.activeKind === 'lineNotes') this.lineNotesRefreshPending = true;
    clearTimeout(this.lineNotesTimer);
    this.lineNotesTimer = setTimeout(() => void this.refreshLineNotes(), 400);
  }

  lineNotesDocumentChanged(document: vscode.TextDocument): void {
    if (!this.lineNotesEnabled) return;
    if (this.activeKind === 'lineNotes' && this.pendingLineNotesEditor?.document === document) this.cancel(false);
    this.lineNotes.clearDocument(document.uri.toString());
    if (vscode.window.activeTextEditor?.document === document) {
      this.lineNotesCount = 0;
      this.scheduleLineNotes(vscode.window.activeTextEditor);
      this.emit();
    }
  }

  async selectModel(): Promise<void> {
    try {
      this.modelName = await this.models.selectInteractive();
      this.error = null;
    } catch (error) {
      this.error = userFacingError(error);
    }
    this.emit();
  }

  async explainFromEditor(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!supportedEditor(editor)) {
      this.fail('Open a source file and place the cursor in code to explain.');
      return;
    }
    this.target = await targetFromEditor(editor);
    await this.revealView('explain');
    await this.startExplanation(this.target.hasSelection ? 'selection' : 'line', 'quick');
  }

  async explainSymbol(uri: vscode.Uri, range: vscode.Range, scope: Scope): Promise<void> {
    if (!['function', 'class'].includes(scope)) return;
    this.target = await createTarget(uri, range.start);
    await this.revealView('explain');
    await this.startExplanation(scope, 'quick');
  }

  async traceFromEditor(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!supportedEditor(editor)) {
      this.fail('Open a source file and place the cursor inside a function to trace.');
      return;
    }
    this.target = await targetFromEditor(editor);
    await this.revealView('flow');
    await this.startFlow('callees');
  }

  async traceSymbol(uri: vscode.Uri, range: vscode.Range): Promise<void> {
    this.target = await createTarget(uri, range.start);
    await this.revealView('flow');
    await this.startFlow('callees');
  }

  async generateGuide(): Promise<void> {
    await this.revealView('guide');
    await this.startGuide();
  }

  async openWalkthrough(): Promise<void> {
    await this.revealView('walkthrough');
  }

  async openSource(location: SourceLocation): Promise<void> {
    try {
      const uri = vscode.Uri.parse(location.uri);
      if (!['file', 'untitled', 'vscode-remote'].includes(uri.scheme) || isSensitivePath(uri.path)) {
        throw new FriendlyError('That source location is not available.');
      }
      const document = await vscode.workspace.openTextDocument(uri);
      const range = document.validateRange(fromRangeData(location.range));
      const editor = await vscode.window.showTextDocument(document, { preview: true, preserveFocus: false });
      editor.selection = new vscode.Selection(range.start, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      this.scheduleLineNotes(editor);
      clearTimeout(this.highlightTimer);
      editor.setDecorations(this.highlight, [range]);
      this.highlightTimer = setTimeout(() => editor.setDecorations(this.highlight, []), 2_200);
    } catch (error) {
      this.fail(error instanceof FriendlyError ? error.message : 'The source file could not be opened. It may have moved or been deleted.');
    }
  }

  async clearData(): Promise<void> {
    const confirmed = await vscode.window.showWarningMessage(
      'Clear CodeScope’s explanation history, cached answers, reading progress, walkthroughs, and line notes?',
      { modal: true }, 'Clear Local Data',
    );
    if (!confirmed) return;
    this.cancel(false);
    await this.store.clear();
    this.explanation = null;
    this.flow = null;
    this.guide = null;
    this.walkthrough = null;
    this.walkthroughTrail = [];
    this.retryAction = null;
    this.lineNotes.clear();
    this.lineNotesStatus = 'idle';
    this.lineNotesCount = 0;
    this.notice = 'Local reading data cleared, including line notes.';
    this.error = null;
    this.scheduleLineNotes(vscode.window.activeTextEditor);
    this.emit();
  }

  cancel(showNotice = true): void {
    if (!this.activeRequest) return;
    this.activeRequest.cancellation.cancel();
    this.activeRequest.cancellation.dispose();
    this.activeRequest = undefined;
    this.requestSerial += 1;
    if (this.activeKind === 'lineNotes') this.lineNotesStatus = 'idle';
    this.activeKind = null;
    this.retryAction = null;
    this.status = 'idle';
    if (showNotice) this.notice = 'Request cancelled. Partial content has been kept.';
    this.emit();
  }

  dispose(): void {
    this.activeRequest?.cancellation.cancel();
    clearTimeout(this.highlightTimer);
    clearTimeout(this.lineNotesTimer);
    this.lineNotes.dispose();
    this.highlight.dispose();
  }

  private async handleMessage(message: WebviewMessage): Promise<void> {
    try {
      switch (message.type) {
        case 'ready':
          this.emit();
          if (this.pendingView) this.post({ type: 'revealView', view: this.pendingView });
          break;
        case 'requestExplanation':
          await this.startExplanation(message.scope, message.detail, undefined, message.regenerate);
          break;
        case 'requestFollowUp': {
          const selected = this.explanation?.id === message.explanationId
            ? this.explanation : this.store.history.find((item) => item.id === message.explanationId);
          if (!selected) throw new FriendlyError('That explanation is no longer in reading history.');
          this.explanation = selected;
          this.target = selected.target;
          await this.startExplanation(selected.scope, selected.detail, message.question.trim());
          break;
        }
        case 'requestFlow':
          await this.startFlow(message.direction);
          break;
        case 'requestGuide':
          await this.startGuide();
          break;
        case 'requestWalkthrough':
          await this.startWalkthrough(message.goal, message.fromStepId);
          break;
        case 'regenerateWalkthrough':
          await this.regenerateWalkthrough();
          break;
        case 'toggleLineNotes':
          await this.toggleLineNotes();
          break;
        case 'regenerateLineNotes':
          await this.regenerateLineNotes();
          break;
        case 'retry':
          if (this.retryAction && !this.activeRequest) await this.retryAction();
          break;
        case 'selectWalkthroughStep':
          if (this.walkthrough && !this.activeRequest) {
            this.walkthrough = {
              ...this.walkthrough,
              currentStep: Math.max(0, Math.min(message.index, this.walkthrough.steps.length)),
            };
            await this.store.saveWalkthrough(this.walkthrough, this.walkthroughTrail);
            this.emit();
          }
          break;
        case 'returnWalkthrough':
          if (this.walkthroughTrail.length > 0 && !this.activeRequest) {
            const parent = this.walkthroughTrail[this.walkthroughTrail.length - 1]!;
            this.walkthroughTrail = this.walkthroughTrail.slice(0, -1);
            this.walkthrough = parent;
            this.notice = null;
            await this.store.saveWalkthrough(this.walkthrough, this.walkthroughTrail);
            this.emit();
          }
          break;
        case 'selectExplanation': {
          const selected = this.store.history.find((item) => item.id === message.id);
          if (!selected) return;
          this.explanation = selected;
          this.target = selected.target;
          this.error = null;
          this.notice = null;
          this.emit();
          break;
        }
        case 'togglePin': {
          const updated = await this.store.togglePin(message.id);
          if (updated && this.explanation?.id === updated.id) this.explanation = updated;
          this.emit();
          break;
        }
        case 'toggleGuideStop':
          if (this.guide) {
            this.guide = {
              ...this.guide,
              stops: this.guide.stops.map((stop) => stop.id === message.id ? { ...stop, completed: !stop.completed } : stop),
            };
            await this.store.saveGuide(this.guide);
            this.emit();
          }
          break;
        case 'openSource':
          await this.openSource(message.location);
          break;
        case 'toggleLanguage':
          await this.toggleLanguage();
          break;
        case 'cancel':
          this.cancel();
          break;
        case 'selectModel':
          await this.selectModel();
          break;
        case 'clearData':
          await this.clearData();
          break;
        case 'dismissMessage':
          this.error = null;
          this.notice = null;
          this.retryAction = null;
          this.emit();
          break;
      }
    } catch (error) {
      this.fail(userFacingError(error));
    }
  }

  private async refreshLineNotes(editor = this.pendingLineNotesEditor ?? vscode.window.activeTextEditor, regenerate = false): Promise<void> {
    if (!this.lineNotesEnabled || !supportedEditor(editor) || this.activeRequest) return;
    if (isSensitivePath(editor.document.uri.path) || editor.visibleRanges.length === 0) return;
    this.lineNotesRefreshPending = false;
    const documentVersion = editor.document.version;
    const built = buildLineNotesRequest(editor.document, editor.visibleRanges[0]!);
    const range = fromRangeData(built.source.range);
    this.pendingLineNotesEditor = editor;
    this.lineNotesPath = vscode.workspace.asRelativePath(editor.document.uri, false);
    if (!editor.document.getText(range).trim()) {
      this.lineNotesCount = 0;
      this.lineNotesStatus = 'ready';
      this.emit();
      return;
    }
    const key = lineNotesCacheKey(editor.document.uri.toString(), documentVersion, range, this.language);
    const cached = regenerate ? undefined : this.lineNotes.cached(key);
    if (cached !== undefined) {
      const previousStatus = this.lineNotesStatus;
      const previousCount = this.lineNotesCount;
      this.lineNotesCount = this.lineNotes.render(editor);
      this.lineNotesStatus = 'ready';
      if (previousStatus !== 'ready' || previousCount !== this.lineNotesCount) this.emit();
      return;
    }
    this.retryAction = () => this.refreshLineNotes(editor, regenerate);
    const request = this.beginRequest('lineNotes');
    this.lineNotesStatus = 'loading';
    this.emit();
    try {
      const model = await this.models.resolveModel();
      if (!this.current(request)) return;
      this.modelName = model.name;
      this.status = 'waiting';
      this.emit();
      const result = await this.models.send(model, built.instruction, built.sections, this.language, () => {
        if (!this.current(request)) return;
        this.status = 'streaming';
        this.emit();
      }, request.cancellation.token);
      if (!this.current(request)) return;
      if (editor.document.version !== documentVersion) {
        this.finishRequest(request);
        this.scheduleLineNotes(editor);
        return;
      }
      const notes = parseLineNotes(result.text, built);
      this.lineNotes.save(key, { uri: editor.document.uri.toString(), version: documentVersion, notes });
      this.lineNotesCount = this.lineNotes.render(editor);
      this.lineNotesStatus = 'ready';
      this.finishRequest(request);
    } catch (error) {
      this.finishWithError(request, error);
    }
  }

  private async startExplanation(scope: Scope, detail: DetailLevel, followUpQuestion?: string, regenerate = false): Promise<void> {
    if (!this.target) {
      this.fail('Open a source file before starting an explanation.');
      return;
    }
    if (followUpQuestion !== undefined && !followUpQuestion) {
      this.fail('Type a follow-up question first.');
      return;
    }
    const retryTarget = this.target;
    const retryExplanation = this.explanation;
    this.retryAction = async () => {
      this.target = retryTarget;
      this.explanation = retryExplanation;
      await this.startExplanation(scope, detail, followUpQuestion, regenerate);
    };
    const request = this.beginRequest('explain');
    const previous = followUpQuestion ? this.explanation : null;
    const working: Explanation = previous ? {
      ...previous,
      followUps: [...previous.followUps, { question: followUpQuestion!, answer: '' }],
      fromCache: false,
    } : {
      id: id('explanation'), target: this.target, scope, detail,
      title: 'Preparing explanation', markdown: '', sources: [], followUps: [],
      createdAt: Date.now(), pinned: false, modelName: '', fromCache: false,
    };
    this.explanation = working;
    this.emit();

    try {
      const context = await collectExplanationContext(this.target, scope, detail, request.cancellation.token);
      if (!this.current(request)) return;
      this.target = context.target;
      working.target = context.target;
      working.title = context.title;
      working.sources = context.sources;
      this.emit();
      const model = await this.models.resolveModel();
      if (!this.current(request)) return;
      this.modelName = model.name;
      const cacheKey = explanationCacheKey(`${context.fingerprint}|${this.language}`, model.id);
      if (!previous && !regenerate) {
        const cached = this.store.cached(cacheKey);
        if (cached) {
          const pinned = this.store.history.find((item) => item.id === cached.id)?.pinned ?? false;
          this.explanation = { ...cached, target: context.target, title: context.title, pinned, fromCache: true };
          this.status = 'idle';
          this.activeKind = null;
          this.activeRequest = undefined;
          request.cancellation.dispose();
          this.notice = 'Loaded from the local cache; no model request was sent.';
          this.retryAction = null;
          await this.store.saveExplanation(this.explanation);
          this.emit();
          return;
        }
      }

      const priorAnswer = previous
        ? [previous.markdown, ...previous.followUps.map((item) => `Question: ${item.question}\nAnswer: ${item.answer}`)].join('\n\n')
        : '';
      const prompt = previous
        ? followUpPrompt(context, priorAnswer, followUpQuestion!)
        : explanationPrompt(context, detail);
      this.status = 'waiting';
      this.emit();
      const result = await this.models.send(model, prompt.instruction, prompt.sections, this.language, (fragment) => {
        if (!this.current(request)) return;
        this.status = 'streaming';
        if (previous) {
          const last = working.followUps[working.followUps.length - 1];
          if (last) last.answer += fragment;
        } else {
          working.markdown += fragment;
        }
        this.emit();
      }, request.cancellation.token);
      if (!this.current(request)) return;
      const validSources = context.sources.filter((source) => result.usedSectionIds.includes(source.id));
      working.sources = validSources;
      working.modelName = result.modelName;
      if (previous) {
        const last = working.followUps[working.followUps.length - 1];
        if (last) last.answer = cleanCitations(last.answer, validSources.map((source) => source.id));
      } else {
        working.markdown = cleanCitations(result.text, validSources.map((source) => source.id));
      }
      await this.store.saveExplanation(working);
      if (!previous) await this.store.cacheExplanation(cacheKey, working);
      this.notice = previous ? 'Follow-up added to this explanation.' : null;
      this.finishRequest(request);
    } catch (error) {
      this.finishWithError(request, error);
    }
  }

  private async startFlow(direction: FlowDirection): Promise<void> {
    if (!this.target) {
      this.fail('Open a source file and place the cursor inside a function first.');
      return;
    }
    const retryTarget = this.target;
    this.retryAction = async () => {
      this.target = retryTarget;
      await this.startFlow(direction);
    };
    const request = this.beginRequest('flow');
    this.flow = null;
    this.emit();
    try {
      const built = await buildFlow(this.target, direction, request.cancellation.token);
      if (!this.current(request)) return;
      const working: FlowResult = {
        id: id('flow'), target: built.target, rootId: built.rootId, direction,
        nodes: built.nodes, edges: built.edges, sources: built.sources,
        markdown: '', modelName: '',
      };
      this.target = built.target;
      this.flow = working;
      this.emit();
      const model = await this.models.resolveModel();
      if (!this.current(request)) return;
      this.modelName = model.name;
      const prompt = flowPrompt(direction, built.graph, built.sources);
      this.status = 'waiting';
      this.emit();
      const result = await this.models.send(model, prompt.instruction, prompt.sections, this.language, (fragment) => {
        if (!this.current(request)) return;
        this.status = 'streaming';
        working.markdown += fragment;
        this.emit();
      }, request.cancellation.token);
      if (!this.current(request)) return;
      working.sources = built.sources.filter((source) => result.usedSectionIds.includes(source.id));
      working.modelName = result.modelName;
      working.markdown = cleanCitations(result.text, working.sources.map((source) => source.id));
      this.finishRequest(request);
    } catch (error) {
      this.finishWithError(request, error);
    }
  }

  private async startGuide(): Promise<void> {
    this.retryAction = () => this.startGuide();
    const request = this.beginRequest('guide');
    this.emit();
    try {
      const built = await buildGuideRequest(request.cancellation.token);
      if (!this.current(request)) return;
      const model = await this.models.resolveModel();
      if (!this.current(request)) return;
      this.modelName = model.name;
      this.status = 'waiting';
      this.emit();
      let announcedStream = false;
      const result = await this.models.send(model, built.instruction, built.sections, this.language, () => {
        if (!this.current(request) || announcedStream) return;
        announcedStream = true;
        this.status = 'streaming';
        this.emit();
      }, request.cancellation.token);
      if (!this.current(request)) return;
      this.guide = parseGuide(result.text, built, result.modelName, result.usedSectionIds);
      await this.store.saveGuide(this.guide);
      this.notice = 'Your reading guide is ready.';
      this.finishRequest(request);
    } catch (error) {
      this.finishWithError(request, error);
    }
  }

  private async startWalkthrough(goalValue: string, fromStepId?: string, regeneratedParent?: Walkthrough): Promise<void> {
    const goal = goalValue.trim().slice(0, 400);
    if (!goal) {
      this.fail('Describe the flow or behavior you want to understand first.');
      return;
    }
    let focus: WalkthroughFocus | undefined;
    const originWalkthrough = regeneratedParent ?? this.walkthrough;
    if (fromStepId) {
      const step = originWalkthrough?.steps.find((item) => item.id === fromStepId);
      const source = step && originWalkthrough?.sources.find((item) => item.id === step.sourceId);
      if (!step || !source || !originWalkthrough) {
        this.fail('That walkthrough step is no longer available. Start a new walkthrough instead.');
        return;
      }
      focus = { goal: originWalkthrough.goal, stepTitle: step.title, stepId: step.id, source };
    }
    const parent = focus ? originWalkthrough : null;
    const parentTrail = focus ? regeneratedParent ? this.walkthroughTrail.slice(0, -1) : this.walkthroughTrail : [];
    const retryWalkthrough = this.walkthrough;
    const retryTrail = this.walkthroughTrail;
    this.retryAction = async () => {
      this.walkthrough = retryWalkthrough;
      this.walkthroughTrail = retryTrail;
      await this.startWalkthrough(goal, fromStepId, regeneratedParent);
    };
    const request = this.beginRequest('walkthrough');
    this.emit();
    try {
      const planBuild = await buildWalkthroughPlanRequest(goal, focus, request.cancellation.token);
      if (!this.current(request)) return;
      const model = await this.models.resolveModel();
      if (!this.current(request)) return;
      this.modelName = model.name;
      this.status = 'waiting';
      this.emit();
      const planResult = await this.models.send(
        model, planBuild.instruction, planBuild.sections, this.language, () => {}, request.cancellation.token,
      );
      if (!this.current(request)) return;
      const plan = parseWalkthroughPlan(planResult.text, goal);
      this.status = 'collecting';
      this.emit();
      const built = await buildWalkthroughRequest(goal, planBuild, plan, focus, request.cancellation.token);
      if (!this.current(request)) return;
      this.status = 'waiting';
      this.emit();
      let announcedStream = false;
      const result = await this.models.send(model, built.instruction, built.sections, this.language, () => {
        if (!this.current(request) || announcedStream) return;
        announcedStream = true;
        this.status = 'streaming';
        this.emit();
      }, request.cancellation.token);
      if (!this.current(request)) return;
      const next = parseWalkthrough(result.text, built, result.modelName, result.usedSectionIds);
      this.walkthrough = next;
      this.walkthroughTrail = parent ? [...parentTrail, parent].slice(-6) : [];
      await this.store.saveWalkthrough(this.walkthrough, this.walkthroughTrail);
      this.notice = focus ? 'Your detour is ready. Return to the main walkthrough at any time.' : 'Your source-linked walkthrough is ready.';
      this.finishRequest(request);
    } catch (error) {
      this.finishWithError(request, error);
    }
  }

  private async regenerateWalkthrough(): Promise<void> {
    const current = this.walkthrough;
    if (!current) {
      this.fail('Start a walkthrough before regenerating one.');
      return;
    }
    const parent = this.walkthroughTrail[this.walkthroughTrail.length - 1];
    let fromStepId: string | undefined;
    if (current.origin) {
      if (!parent || parent.goal !== current.origin.goal) {
        this.fail('The parent walkthrough is unavailable. Start this question as a new walkthrough instead.');
        return;
      }
      fromStepId = current.origin.stepId ?? parent.steps.find((step) => step.title === current.origin?.stepTitle)?.id;
      if (!fromStepId || !parent.steps.some((step) => step.id === fromStepId)) {
        this.fail('The original detour stop is unavailable. Start this question as a new walkthrough instead.');
        return;
      }
    }
    await this.startWalkthrough(current.goal, fromStepId, parent);
  }

  private beginRequest(kind: RequestKind): ActiveRequest {
    this.activeRequest?.cancellation.cancel();
    this.activeRequest?.cancellation.dispose();
    const request = { serial: ++this.requestSerial, cancellation: new vscode.CancellationTokenSource() };
    this.activeRequest = request;
    this.activeKind = kind;
    this.status = 'collecting';
    this.error = null;
    this.notice = null;
    return request;
  }

  private current(request: ActiveRequest): boolean {
    return this.requestSerial === request.serial && !request.cancellation.token.isCancellationRequested;
  }

  private finishRequest(request: ActiveRequest): void {
    if (!this.current(request)) return;
    const completedKind = this.activeKind;
    request.cancellation.dispose();
    this.activeRequest = undefined;
    this.activeKind = null;
    this.retryAction = null;
    this.status = 'idle';
    this.error = null;
    this.emit();
    if (completedKind && (completedKind !== 'lineNotes' || this.lineNotesRefreshPending)) {
      this.scheduleLineNotes(this.pendingLineNotesEditor);
    }
  }

  private finishWithError(request: ActiveRequest, error: unknown): void {
    if (this.requestSerial !== request.serial) return;
    this.activeRequest = undefined;
    if (this.activeKind === 'lineNotes') this.lineNotesStatus = 'idle';
    this.activeKind = null;
    this.status = 'idle';
    request.cancellation.dispose();
    if (request.cancellation.token.isCancellationRequested || error instanceof vscode.CancellationError) {
      this.notice = 'Request cancelled. Partial content has been kept.';
    } else {
      this.error = userFacingError(error);
    }
    this.emit();
  }

  private fail(message: string): void {
    this.error = message;
    this.retryAction = null;
    this.emit();
  }

  private async revealView(view: ReadingView): Promise<void> {
    this.pendingView = view;
    await vscode.commands.executeCommand('codescope.sidebar.focus');
    this.view?.show(false);
    this.post({ type: 'revealView', view });
  }

  private emit(): void {
    this.post({ type: 'state', state: this.state });
  }

  private post(message: { type: 'state'; state: PanelState } | { type: 'revealView'; view: ReadingView }): void {
    void this.view?.webview.postMessage(message);
  }

  private get state(): PanelState {
    return {
      workspaceName: vscode.workspace.workspaceFolders?.[0]?.name ?? 'No workspace',
      target: this.target,
      explanation: this.explanation,
      history: this.store.history,
      flow: this.flow,
      guide: this.guide,
      walkthrough: this.walkthrough,
      walkthroughTrail: this.walkthroughTrail,
      activeRequest: this.activeKind,
      status: this.status,
      modelName: this.modelName,
      language: this.language,
      error: this.error,
      notice: this.notice,
      canRetry: this.error !== null && this.retryAction !== null,
      lineNotes: {
        enabled: this.lineNotesEnabled,
        status: this.lineNotesStatus,
        path: this.lineNotesPath,
        count: this.lineNotesCount,
      },
    };
  }

  private html(webview: vscode.Webview): string {
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.css'));
    const nonce = randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; font-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
  <link rel="stylesheet" href="${style}">
  <title>CodeScope</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

function configuredOutputLanguage(): OutputLanguage {
  const preference = vscode.workspace.getConfiguration('codescope').get<string>('language', 'auto');
  if (preference === 'chinese' || preference === 'english') return preference;
  return vscode.env.language.toLowerCase().startsWith('zh') ? 'chinese' : 'english';
}
