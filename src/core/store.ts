import * as crypto from 'node:crypto';
import type * as vscode from 'vscode';
import type { Explanation, ReadingGuide, Walkthrough } from '../shared/types';

interface CachedEntry {
  key: string;
  explanation: Explanation;
}

interface PersistedState {
  history: Explanation[];
  guide: ReadingGuide | null;
  walkthrough: Walkthrough | null;
  walkthroughTrail: Walkthrough[];
  cache: CachedEntry[];
}

const EMPTY: PersistedState = { history: [], guide: null, walkthrough: null, walkthroughTrail: [], cache: [] };

export class ReadingStore {
  private state: PersistedState;

  constructor(private readonly workspaceState: vscode.Memento) {
    this.state = { ...EMPTY, ...workspaceState.get<Partial<PersistedState>>('codescope.readingState.v1', {}) };
  }

  get history(): Explanation[] {
    return this.state.history;
  }

  get guide(): ReadingGuide | null {
    return this.state.guide;
  }

  get walkthrough(): Walkthrough | null {
    return this.state.walkthrough;
  }

  get walkthroughTrail(): Walkthrough[] {
    return this.state.walkthroughTrail;
  }

  async saveExplanation(explanation: Explanation): Promise<void> {
    const saved = { ...explanation, fromCache: undefined };
    this.state.history = [saved, ...this.state.history.filter((item) => item.id !== explanation.id)]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt)
      .slice(0, 20);
    await this.persist();
  }

  async cacheExplanation(key: string, explanation: Explanation): Promise<void> {
    this.state.cache = [{ key, explanation }, ...this.state.cache.filter((item) => item.key !== key)].slice(0, 12);
    await this.persist();
  }

  cached(key: string): Explanation | undefined {
    return this.state.cache.find((item) => item.key === key)?.explanation;
  }

  async togglePin(idValue: string): Promise<Explanation | undefined> {
    const item = this.state.history.find((explanation) => explanation.id === idValue);
    if (!item) return undefined;
    const updated = { ...item, pinned: !item.pinned };
    await this.saveExplanation(updated);
    return updated;
  }

  async saveGuide(guide: ReadingGuide): Promise<void> {
    this.state.guide = guide;
    await this.persist();
  }

  async saveWalkthrough(walkthrough: Walkthrough | null, trail: Walkthrough[]): Promise<void> {
    this.state.walkthrough = walkthrough;
    this.state.walkthroughTrail = trail.slice(-6);
    await this.persist();
  }

  async clear(): Promise<void> {
    this.state = { ...EMPTY, history: [], walkthroughTrail: [], cache: [] };
    await this.persist();
  }

  private async persist(): Promise<void> {
    await this.workspaceState.update('codescope.readingState.v1', this.state);
  }
}

export function explanationCacheKey(fingerprint: string, modelId: string): string {
  return crypto.createHash('sha256').update(`${fingerprint}|${modelId}`).digest('hex');
}
