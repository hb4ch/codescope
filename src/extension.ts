import * as vscode from 'vscode';
import { ReadingCodeLens } from './editor/ReadingCodeLens';
import { ModelService } from './model/ModelService';
import { SidebarProvider } from './panel/SidebarProvider';
import { ReadingStore } from './core/store';
import type { Scope, SourceLocation } from './shared/types';

export function activate(context: vscode.ExtensionContext): void {
  const models = new ModelService();
  const store = new ReadingStore(context.workspaceState);
  const sidebar = new SidebarProvider(context.extensionUri, models, store);
  const codeLens = new ReadingCodeLens();
  let targetTimer: NodeJS.Timeout | undefined;
  const scheduleTargetUpdate = (editor: vscode.TextEditor | undefined) => {
    clearTimeout(targetTimer);
    targetTimer = setTimeout(() => void sidebar.updateTarget(editor), 250);
  };

  context.subscriptions.push(
    sidebar,
    codeLens,
    { dispose: () => clearTimeout(targetTimer) },
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewType, sidebar),
    vscode.languages.registerCodeLensProvider([
      { language: '*', scheme: 'file' },
      { language: '*', scheme: 'untitled' },
      { language: '*', scheme: 'vscode-remote' },
    ], codeLens),
    vscode.commands.registerCommand('codescope.explain', () => sidebar.explainFromEditor()),
    vscode.commands.registerCommand('codescope.trace', () => sidebar.traceFromEditor()),
    vscode.commands.registerCommand('codescope.generateGuide', () => sidebar.generateGuide()),
    vscode.commands.registerCommand('codescope.walkthrough', () => sidebar.openWalkthrough()),
    vscode.commands.registerCommand('codescope.toggleLanguage', () => sidebar.toggleLanguage()),
    vscode.commands.registerCommand('codescope.toggleLineNotes', () => sidebar.toggleLineNotes()),
    vscode.commands.registerCommand('codescope.regenerateLineNotes', () => sidebar.regenerateLineNotes()),
    vscode.commands.registerCommand('codescope.clearData', () => sidebar.clearData()),
    vscode.commands.registerCommand('codescope.selectModel', async () => {
      await vscode.commands.executeCommand('codescope.sidebar.focus');
      await sidebar.selectModel();
    }),
    vscode.commands.registerCommand('codescope.explainSymbol',
      (uri: vscode.Uri, range: vscode.Range, scope: Scope) => sidebar.explainSymbol(uri, range, scope)),
    vscode.commands.registerCommand('codescope.traceSymbol',
      (uri: vscode.Uri, range: vscode.Range) => sidebar.traceSymbol(uri, range)),
    vscode.commands.registerCommand('codescope.openSource',
      (location: SourceLocation) => sidebar.openSource(location)),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      scheduleTargetUpdate(editor);
      sidebar.scheduleLineNotes(editor);
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => scheduleTargetUpdate(event.textEditor)),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      if (event.textEditor === vscode.window.activeTextEditor) sidebar.scheduleLineNotes(event.textEditor);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      sidebar.lineNotesDocumentChanged(event.document);
      if (event.document === vscode.window.activeTextEditor?.document) {
        scheduleTargetUpdate(vscode.window.activeTextEditor);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('codescope.model')) sidebar.modelPreferenceChanged();
      if (event.affectsConfiguration('codescope.language')) sidebar.languagePreferenceChanged();
      if (event.affectsConfiguration('codescope.lineNotes.enabled')) sidebar.lineNotesPreferenceChanged();
    }),
  );
}

export function deactivate(): void {}
