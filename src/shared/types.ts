export type Scope = 'line' | 'selection' | 'function' | 'class' | 'file';
export type DetailLevel = 'quick' | 'deep';
export type OutputLanguage = 'english' | 'chinese';
export type ReadingView = 'explain' | 'flow' | 'guide' | 'walkthrough';
export type FlowDirection = 'callers' | 'callees';
export type RequestKind = 'explain' | 'flow' | 'guide' | 'walkthrough' | 'lineNotes';
export type RequestStatus = 'idle' | 'collecting' | 'waiting' | 'streaming';

export interface PositionData {
  line: number;
  character: number;
}

export interface RangeData {
  start: PositionData;
  end: PositionData;
}

export interface SourceLocation {
  uri: string;
  path: string;
  range: RangeData;
}

export interface SourceTarget {
  uri: string;
  path: string;
  documentVersion: number;
  position: PositionData;
  selection?: RangeData;
  hasSelection: boolean;
  availableScopes: Scope[];
}

export interface SourceRef extends SourceLocation {
  id: string;
  reason: string;
  excerpt: string;
}

export interface FollowUp {
  question: string;
  answer: string;
}

export interface Explanation {
  id: string;
  target: SourceTarget;
  scope: Scope;
  detail: DetailLevel;
  title: string;
  markdown: string;
  sources: SourceRef[];
  followUps: FollowUp[];
  createdAt: number;
  pinned: boolean;
  modelName: string;
  fromCache?: boolean;
}

export interface FlowNode extends SourceLocation {
  id: string;
  name: string;
  kind: string;
  depth: number;
}

export interface FlowEdge {
  from: string;
  to: string;
}

export interface FlowResult {
  id: string;
  target: SourceTarget;
  rootId: string;
  direction: FlowDirection;
  nodes: FlowNode[];
  edges: FlowEdge[];
  markdown: string;
  sources: SourceRef[];
  modelName: string;
}

export interface GuideConcept {
  term: string;
  explanation: string;
}

export interface GuideStop {
  id: string;
  title: string;
  goal: string;
  explanation: string;
  location?: SourceLocation;
  sourceId?: string;
  completed: boolean;
}

export interface ReadingGuide {
  id: string;
  title: string;
  summary: string;
  architecture: string;
  concepts: GuideConcept[];
  stops: GuideStop[];
  sources: SourceRef[];
  createdAt: number;
  modelName: string;
  workspaceName: string;
}

export interface WalkthroughBranch {
  id: string;
  label: string;
  goal: string;
}

export interface WalkthroughStep {
  id: string;
  title: string;
  explanation: string;
  sourceId: string;
  location: SourceLocation;
  focus: string;
  watchFor: string[];
  branches: WalkthroughBranch[];
}

export interface Walkthrough {
  id: string;
  goal: string;
  title: string;
  overview: string;
  steps: WalkthroughStep[];
  sources: SourceRef[];
  currentStep: number;
  createdAt: number;
  modelName: string;
  workspaceName: string;
  filesExplored: number;
  origin?: { goal: string; stepTitle: string; stepId?: string };
}

export interface LineNote {
  line: number;
  text: string;
}

export interface LineNotesState {
  enabled: boolean;
  status: 'idle' | 'loading' | 'ready';
  path: string | null;
  count: number;
}

export interface PanelState {
  workspaceName: string;
  target: SourceTarget | null;
  explanation: Explanation | null;
  history: Explanation[];
  flow: FlowResult | null;
  guide: ReadingGuide | null;
  walkthrough: Walkthrough | null;
  walkthroughTrail: Walkthrough[];
  activeRequest: RequestKind | null;
  status: RequestStatus;
  modelName: string;
  language: OutputLanguage;
  error: string | null;
  notice: string | null;
  canRetry: boolean;
  lineNotes: LineNotesState;
}

export interface PromptSection {
  id?: string;
  text: string;
  essential?: boolean;
}

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'requestExplanation'; scope: Scope; detail: DetailLevel; regenerate?: boolean }
  | { type: 'requestFollowUp'; question: string; explanationId: string }
  | { type: 'requestFlow'; direction: FlowDirection }
  | { type: 'requestGuide' }
  | { type: 'requestWalkthrough'; goal: string; fromStepId?: string }
  | { type: 'regenerateWalkthrough' }
  | { type: 'toggleLineNotes' }
  | { type: 'regenerateLineNotes' }
  | { type: 'retry' }
  | { type: 'selectWalkthroughStep'; index: number }
  | { type: 'returnWalkthrough' }
  | { type: 'selectExplanation'; id: string }
  | { type: 'togglePin'; id: string }
  | { type: 'toggleGuideStop'; id: string }
  | { type: 'openSource'; location: SourceLocation }
  | { type: 'toggleLanguage' }
  | { type: 'cancel' }
  | { type: 'selectModel' }
  | { type: 'clearData' }
  | { type: 'dismissMessage' };

export type ExtensionMessage =
  | { type: 'state'; state: PanelState }
  | { type: 'revealView'; view: ReadingView };

export interface ModelRunResult {
  text: string;
  modelName: string;
  modelId: string;
  usedSectionIds: string[];
}
