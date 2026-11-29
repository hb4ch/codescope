import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import { FriendlyError } from '../core/errors';
import type { PiChatModel } from './types';

const PI_SYSTEM_PROMPT = 'You are CodeScope, a read-only code-reading assistant. Answer directly with clear Markdown. Never call tools, emit tool markup, or describe a tool workflow. Explain only the code and context supplied by the user.';

export class PiService {
  private catalog: { expires: number; models: Promise<PiChatModel[]> } | undefined;

  async listModels(force = false): Promise<PiChatModel[]> {
    if (!force && this.catalog && this.catalog.expires > Date.now()) return this.catalog.models;
    const models = this.readCatalog();
    this.catalog = { expires: Date.now() + 60_000, models };
    return models;
  }

  async send(
    model: PiChatModel,
    prompt: string,
    onToken: (text: string) => void,
    cancellation: vscode.CancellationToken,
  ): Promise<string> {
    const args = [
      '--model', `${model.provider}/${model.modelId}`,
      '--system-prompt', PI_SYSTEM_PROMPT,
      '--print', '--no-session', '--no-tools', '--no-extensions', '--no-mcp',
      '--no-skills', '--no-context-files', '--mode', 'text', '--', prompt,
    ];
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn('pi', args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      throw new FriendlyError('Pi CLI could not be started. Install Pi or choose a VS Code language model.');
    }

    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdout || !stderr) {
      child.kill('SIGTERM');
      throw new FriendlyError('Pi CLI did not provide a readable response stream.');
    }

    return new Promise<string>((resolve, reject) => {
      let output = '';
      let errorOutput = '';
      let settled = false;
      const timeout = setTimeout(() => {
        child.kill('SIGTERM');
        finish(new FriendlyError('Pi took too long to respond. Try again or choose another model.'));
      }, 180_000);
      const cancelSubscription = cancellation.onCancellationRequested(() => child.kill('SIGTERM'));
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        cancelSubscription.dispose();
        if (error) reject(error);
        else resolve(output);
      };
      stdout.setEncoding('utf8');
      stdout.on('data', (chunk: string) => {
        if (cancellation.isCancellationRequested) return;
        output += chunk;
        onToken(chunk);
      });
      stderr.setEncoding('utf8');
      stderr.on('data', (chunk: string) => {
        errorOutput = `${errorOutput}${chunk}`.slice(-8_000);
      });
      child.on('error', () => finish(new FriendlyError('Pi CLI was not found. Install Pi or choose a VS Code language model.')));
      child.on('close', (code) => {
        if (cancellation.isCancellationRequested) {
          finish(new vscode.CancellationError());
          return;
        }
        if (code === 0) {
          if (output.trim()) finish();
          else finish(new FriendlyError('Pi returned an empty response. Try again or choose another model.'));
          return;
        }
        finish(this.requestError(model.provider, errorOutput));
      });
    });
  }

  private async readCatalog(): Promise<PiChatModel[]> {
    return new Promise((resolve) => {
      const child = spawn('pi', ['--list-models'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const timeout = setTimeout(() => {
        child.kill('SIGTERM');
        resolve([]);
      }, 15_000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { output += chunk; });
      child.on('error', () => {
        clearTimeout(timeout);
        resolve([]);
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        resolve(code === 0 ? this.parseCatalog(output) : []);
      });
    });
  }

  private parseCatalog(output: string): PiChatModel[] {
    return output.split('\n').flatMap((line) => {
      const match = line.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+/);
      if (!match || match[1] === 'provider') return [];
      const [, provider, rawId, context, maxOutput] = match;
      const modelId = rawId!.replace(/^~/, '');
      return [{
        kind: 'pi' as const,
        id: `pi:${provider}/${modelId}`,
        name: `${provider}/${modelId}`,
        provider: provider!,
        modelId,
        maxInputTokens: parseSize(context!),
        maxOutputTokens: parseSize(maxOutput!),
      }];
    }).filter((model) => model.maxInputTokens > 0);
  }

  private requestError(provider: string, stderr: string): Error {
    const detail = stderr.toLowerCase();
    if (detail.includes('auth') || detail.includes('api key') || detail.includes('unauthorized') || detail.includes('permission')) {
      return new FriendlyError(`Pi could not authenticate the ${provider} provider. Run “pi auth check --provider ${provider}” or choose another model.`);
    }
    if (detail.includes('quota') || detail.includes('rate') || detail.includes('limit')) {
      return new FriendlyError('The Pi model’s quota or rate limit was reached. Try again later or choose another model.');
    }
    if (detail.includes('model') && (detail.includes('not found') || detail.includes('unknown') || detail.includes('unavailable'))) {
      return new FriendlyError('That Pi model is no longer available. Refresh the model picker and choose another model.');
    }
    return new FriendlyError('The Pi model request failed. Check Pi’s provider readiness or choose another model.');
  }
}

function parseSize(value: string): number {
  const match = value.match(/^([\d.]+)([KM])?$/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  const suffix = match[2]?.toUpperCase();
  return Math.round(amount * (suffix === 'M' ? 1_000_000 : suffix === 'K' ? 1_000 : 1));
}
