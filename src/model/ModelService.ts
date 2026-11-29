import * as vscode from 'vscode';
import type { ModelRunResult, OutputLanguage, PromptSection } from '../shared/types';
import { FriendlyError } from '../core/errors';
import { PiService } from './PiService';
import type { ResolvedChatModel, VsCodeChatModel } from './types';

export class ModelService {
  constructor(private readonly pi = new PiService()) {}

  get configuredLabel(): string {
    const preferred = vscode.workspace.getConfiguration('codescope').get<string>('model', '');
    return preferred || 'Automatic model';
  }

  async resolveModel(): Promise<ResolvedChatModel> {
    const preferred = vscode.workspace.getConfiguration('codescope').get<string>('model', '');
    if (preferred.startsWith('pi:')) {
      const piModels = await this.pi.listModels();
      const selected = piModels.find((model) => model.id === preferred);
      if (!selected) {
        throw new FriendlyError('The selected Pi model is unavailable. Refresh the model picker or check Pi’s provider configuration.');
      }
      return selected;
    }

    let models: vscode.LanguageModelChat[] = [];
    try {
      models = await vscode.lm.selectChatModels({});
    } catch (error) {
      if (preferred) throw this.translateError(error);
    }
    const native = models.find((model) => model.id === preferred || `${model.vendor}/${model.id}` === preferred) ?? models[0];
    if (native) return this.wrapNative(native);

    const piModels = await this.pi.listModels();
    const fallback = piModels[0];
    if (fallback) return fallback;
    throw new FriendlyError('No language model is available. Sign in to a VS Code provider, or configure a model with Pi and try again.');
  }

  async selectInteractive(): Promise<string> {
    const [nativeResult, piModels] = await Promise.all([
      Promise.resolve(vscode.lm.selectChatModels({})).catch(() => [] as vscode.LanguageModelChat[]),
      this.pi.listModels(true),
    ]);
    const items: Array<vscode.QuickPickItem & { value?: string; modelName?: string }> = [];
    if (nativeResult.length > 0) {
      items.push({ label: 'VS Code models', kind: vscode.QuickPickItemKind.Separator });
      for (const model of nativeResult) {
        items.push({
          label: model.name,
          description: `VS Code · ${model.id}`,
          detail: [model.vendor, model.family, model.version].filter(Boolean).join(' · '),
          value: model.id,
          modelName: model.name,
        });
      }
    }
    if (piModels.length > 0) {
      items.push({ label: 'Pi models · existing CLI authentication', kind: vscode.QuickPickItemKind.Separator });
      for (const model of piModels) {
        items.push({
          label: model.modelId,
          description: `Pi · ${model.provider}`,
          detail: `${formatContext(model.maxInputTokens)} context · tools and sessions disabled for CodeScope`,
          value: model.id,
          modelName: model.name,
        });
      }
    }
    if (items.length === 0) {
      throw new FriendlyError('No language models are available. Configure a VS Code provider or a Pi model first.');
    }
    const selected = await vscode.window.showQuickPick(items, {
      title: 'Choose a model for CodeScope',
      placeHolder: 'Search VS Code and Pi models',
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!selected?.value) return this.configuredLabel;
    await vscode.workspace.getConfiguration('codescope').update('model', selected.value, vscode.ConfigurationTarget.Global);
    return selected.modelName ?? selected.value;
  }

  async send(
    model: ResolvedChatModel,
    instruction: string,
    sections: PromptSection[],
    language: OutputLanguage,
    onToken: (text: string) => void,
    cancellation: vscode.CancellationToken,
  ): Promise<ModelRunResult> {
    const languageInstruction = language === 'chinese'
      ? 'Write all prose, headings, explanations, and reading-guide values in Simplified Chinese (简体中文). Keep code identifiers, file paths, citations, JSON keys, and sourceId values unchanged.'
      : 'Write all prose, headings, explanations, and reading-guide values in English. Keep code identifiers, file paths, citations, JSON keys, and sourceId values unchanged.';
    const effectiveInstruction = `${instruction}\n\n${languageInstruction}`;
    const instructionTokens = await this.countTokens(model, effectiveInstruction);
    let remaining = Math.max(256, model.maxInputTokens - instructionTokens - 768);
    const accepted: Array<{ section: PromptSection; text: string }> = [];

    for (const section of sections) {
      if (cancellation.isCancellationRequested) break;
      const cost = await this.countTokens(model, section.text);
      if (cost <= remaining) {
        accepted.push({ section, text: section.text });
        remaining -= cost;
        continue;
      }
      if (section.essential && remaining > 128) {
        const text = await this.truncate(model, section.text, remaining);
        accepted.push({ section, text });
        remaining = 0;
      }
      if (remaining <= 128) break;
    }

    if (!accepted.some(({ section }) => section.id === 'S1')) {
      throw new FriendlyError('The selected code is too large for this model. Try a smaller selection or a model with a larger context window.');
    }

    const prompt = `${effectiveInstruction}\n\n${accepted.map(({ text }) => text).join('\n\n')}`;
    if (model.kind === 'pi') {
      const text = await this.pi.send(model, prompt, onToken, cancellation);
      return {
        text,
        modelName: model.name,
        modelId: model.id,
        usedSectionIds: accepted.flatMap(({ section }) => section.id ? [section.id] : []),
      };
    }

    try {
      const response = await model.native.sendRequest(
        [vscode.LanguageModelChatMessage.User(prompt)], {}, cancellation,
      );
      let text = '';
      for await (const fragment of response.text) {
        if (cancellation.isCancellationRequested) break;
        text += fragment;
        onToken(fragment);
      }
      return {
        text,
        modelName: model.name,
        modelId: model.id,
        usedSectionIds: accepted.flatMap(({ section }) => section.id ? [section.id] : []),
      };
    } catch (error) {
      throw this.translateError(error);
    }
  }

  private wrapNative(model: vscode.LanguageModelChat): VsCodeChatModel {
    return {
      kind: 'vscode',
      id: `vscode:${model.vendor}/${model.id}`,
      name: model.name,
      maxInputTokens: model.maxInputTokens,
      native: model,
    };
  }

  private async countTokens(model: ResolvedChatModel, text: string): Promise<number> {
    if (model.kind === 'pi') return Math.ceil(text.length / 4);
    try {
      return await model.native.countTokens(text);
    } catch {
      return Math.ceil(text.length / 4);
    }
  }

  private async truncate(model: ResolvedChatModel, text: string, budget: number): Promise<string> {
    let low = 0;
    let high = text.length;
    let result = '';
    for (let iteration = 0; iteration < 9 && low <= high; iteration += 1) {
      const middle = Math.floor((low + high) / 2);
      const candidate = `${text.slice(0, Math.ceil(middle * 0.7))}\n… [truncated by CodeScope] …\n${text.slice(-Math.floor(middle * 0.3))}`;
      if (await this.countTokens(model, candidate) <= budget) {
        result = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result || text.slice(0, Math.max(128, budget * 3));
  }

  private translateError(error: unknown): Error {
    if (error instanceof vscode.CancellationError || (error instanceof Error && error.name === 'Canceled')) {
      return new vscode.CancellationError();
    }
    const code = error instanceof vscode.LanguageModelError ? error.code : '';
    const detail = `${code} ${error instanceof Error ? error.message : ''}`.toLowerCase();
    if (detail.includes('permission') || detail.includes('consent') || detail.includes('unauthorized')) {
      return new FriendlyError('Model access was not granted. Allow CodeScope to use the model, or choose another model.');
    }
    if (detail.includes('quota') || detail.includes('rate') || detail.includes('limit')) {
      return new FriendlyError('The model’s quota or rate limit was reached. Wait a moment, switch models, or try a smaller request.');
    }
    if (detail.includes('blocked') || detail.includes('off_topic')) {
      return new FriendlyError('The model blocked this request. Try a smaller, code-focused selection.');
    }
    if (detail.includes('network') || detail.includes('fetch') || detail.includes('connect')) {
      return new FriendlyError('The model could not be reached. Check your connection and try again.');
    }
    return new FriendlyError('The model request failed. Try again, switch models, or reduce the amount of code.');
  }
}

function formatContext(tokens: number): string {
  return tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1_000)}K`;
}
