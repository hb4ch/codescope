import * as vscode from 'vscode';
import { documentSymbols, type CodeSymbol } from '../core/symbols';

const EXPLAINABLE = new Set([
  vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor,
  vscode.SymbolKind.Class, vscode.SymbolKind.Interface, vscode.SymbolKind.Struct, vscode.SymbolKind.Enum,
]);
const CALLABLE = new Set([vscode.SymbolKind.Function, vscode.SymbolKind.Method, vscode.SymbolKind.Constructor]);

export class ReadingCodeLens implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  readonly onDidChangeCodeLenses = this.emitter.event;

  constructor() {
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('codescope.showCodeLens')) this.emitter.fire();
      }),
      vscode.workspace.onDidChangeTextDocument(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.emitter.fire(), 350);
      }),
    );
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!vscode.workspace.getConfiguration('codescope').get<boolean>('showCodeLens', true)) return [];
    const symbols = await documentSymbols(document);
    return this.flatten(symbols).filter((symbol) => EXPLAINABLE.has(symbol.kind)).flatMap((symbol) => {
      const range = new vscode.Range(symbol.selectionRange.start, symbol.selectionRange.start);
      const scope = CALLABLE.has(symbol.kind) ? 'function' : 'class';
      const lenses = [new vscode.CodeLens(range, {
        title: '$(sparkle) Explain',
        command: 'codescope.explainSymbol',
        arguments: [document.uri, symbol.range, scope],
      })];
      if (CALLABLE.has(symbol.kind)) {
        lenses.push(new vscode.CodeLens(range, {
          title: '$(symbol-method) Trace',
          command: 'codescope.traceSymbol',
          arguments: [document.uri, symbol.range],
        }));
      }
      return lenses;
    });
  }

  private flatten(symbols: CodeSymbol[]): CodeSymbol[] {
    return symbols.flatMap((symbol) => [symbol, ...this.flatten(symbol.children)]);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.emitter.dispose();
    this.disposables.forEach((disposable) => disposable.dispose());
  }
}
