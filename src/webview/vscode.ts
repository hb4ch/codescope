import type { ReadingView, WebviewMessage } from '../shared/types';

interface PersistedUiState {
  view?: ReadingView;
}

interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
  getState(): PersistedUiState | undefined;
  setState(state: PersistedUiState): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export const vscode = acquireVsCodeApi();
export const post = (message: WebviewMessage) => vscode.postMessage(message);
