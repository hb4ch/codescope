import * as vscode from 'vscode';
import { inlineLineNote } from '../core/lineNotes';
import type { LineNote } from '../shared/types';

interface LineNoteBatch {
  uri: string;
  version: number;
  notes: LineNote[];
}

export class LineNotesDecorations implements vscode.Disposable {
  private readonly batches = new Map<string, LineNoteBatch>();
  private rendered = new WeakMap<vscode.TextEditor, string>();
  private readonly decoration = vscode.window.createTextEditorDecorationType({
    after: {
      color: new vscode.ThemeColor('editorCodeLens.foreground'),
      fontStyle: 'italic',
      margin: '0 0 0 1.25em',
    },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });

  cached(key: string): LineNote[] | undefined {
    return this.batches.get(key)?.notes;
  }

  save(key: string, batch: LineNoteBatch): void {
    this.batches.delete(key);
    this.batches.set(key, batch);
    while (this.batches.size > 12) {
      const oldest = this.batches.keys().next().value;
      if (oldest) this.batches.delete(oldest);
    }
  }

  render(editor: vscode.TextEditor): number {
    const uri = editor.document.uri.toString();
    const byLine = new Map<number, LineNote>();
    const batches = [...this.batches.values()].reverse();
    for (const batch of batches) {
      if (batch.uri !== uri || batch.version !== editor.document.version) continue;
      for (const note of batch.notes) {
        if (note.line < editor.document.lineCount && !byLine.has(note.line)) byLine.set(note.line, note);
      }
    }
    const notes = [...byLine.values()].sort((a, b) => a.line - b.line);
    const signature = JSON.stringify([editor.document.version, notes]);
    if (this.rendered.get(editor) === signature) return notes.length;
    editor.setDecorations(this.decoration, notes.map((note) => {
      const position = editor.document.lineAt(note.line).range.end;
      return {
        range: new vscode.Range(position, position),
        hoverMessage: new vscode.MarkdownString().appendText(`Line ${note.line + 1}\n\n${note.text}`),
        renderOptions: { after: { contentText: `  ${inlineLineNote(note.text)}` } },
      };
    }));
    this.rendered.set(editor, signature);
    return notes.length;
  }

  hideAll(): void {
    this.rendered = new WeakMap();
    for (const editor of vscode.window.visibleTextEditors) editor.setDecorations(this.decoration, []);
  }

  clear(): void {
    this.batches.clear();
    this.hideAll();
  }

  clearDocument(uriValue: string): void {
    for (const [key, batch] of this.batches) {
      if (batch.uri === uriValue) this.batches.delete(key);
    }
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uriValue) {
        this.rendered.delete(editor);
        editor.setDecorations(this.decoration, []);
      }
    }
  }

  dispose(): void {
    this.batches.clear();
    this.decoration.dispose();
  }
}

export function lineNotesCacheKey(
  uri: string,
  version: number,
  range: vscode.Range,
  language: string,
): string {
  return JSON.stringify([uri, version, range.start.line, range.end.line, language]);
}
