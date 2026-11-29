import type * as vscode from 'vscode';

export interface VsCodeChatModel {
  kind: 'vscode';
  id: string;
  name: string;
  maxInputTokens: number;
  native: vscode.LanguageModelChat;
}

export interface PiChatModel {
  kind: 'pi';
  id: string;
  name: string;
  provider: string;
  modelId: string;
  maxInputTokens: number;
  maxOutputTokens: number;
}

export type ResolvedChatModel = VsCodeChatModel | PiChatModel;
