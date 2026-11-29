import * as vscode from 'vscode';

const ALWAYS_EXCLUDED = [
  '**/.git/**', '**/node_modules/**', '**/dist/**', '**/out/**', '**/build/**',
  '**/coverage/**', '**/.next/**', '**/.nuxt/**', '**/target/**', '**/vendor/**',
  '**/.venv/**', '**/venv/**', '**/__pycache__/**', '**/.idea/**', '**/.vscode-test/**',
];

const SECRET_NAME = /(?:^|\/)(?:\.env(?:\..*)?|.*(?:credential|secret).*|.*\.(?:pem|key|p12|pfx))$/i;
const MAX_FILE_SIZE = 240_000;

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\0/g, '.*');
  return new RegExp(`(?:^|/)${escaped}$`, 'i');
}

export function isSensitivePath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/');
  if (SECRET_NAME.test(normalized)) {
    return true;
  }
  const configured = vscode.workspace.getConfiguration('codescope').get<string[]>('excludedGlobs', []);
  return configured.some((glob) => globToRegExp(glob).test(normalized));
}

export function workspaceExcludeGlob(): string {
  const configured = vscode.workspace.getConfiguration('codescope').get<string[]>('excludedGlobs', []);
  const filesExclude = vscode.workspace.getConfiguration('files').get<Record<string, boolean>>('exclude', {});
  const searchExclude = vscode.workspace.getConfiguration('search').get<Record<string, boolean>>('exclude', {});
  const settingGlobs = [...Object.entries(filesExclude), ...Object.entries(searchExclude)]
    .filter(([, excluded]) => excluded)
    .map(([glob]) => glob.includes('/') ? glob : `**/${glob}/**`);
  return `{${[...new Set([...ALWAYS_EXCLUDED, ...configured, ...settingGlobs])].join(',')}}`;
}

export async function readWorkspaceText(uri: vscode.Uri, maxLength = 24_000): Promise<string | undefined> {
  if (isSensitivePath(uri.path)) {
    return undefined;
  }
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.size > MAX_FILE_SIZE || stat.size === 0) {
      return undefined;
    }
    const bytes = await vscode.workspace.fs.readFile(uri);
    if (bytes.subarray(0, 2_000).includes(0)) {
      return undefined;
    }
    const text = new TextDecoder().decode(bytes);
    return text.length > maxLength ? `${text.slice(0, maxLength)}\n… [truncated by CodeScope]` : text;
  } catch {
    return undefined;
  }
}

export function supportedEditor(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
  return Boolean(editor && ['file', 'untitled', 'vscode-remote'].includes(editor.document.uri.scheme));
}
