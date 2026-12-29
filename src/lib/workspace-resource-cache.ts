import { ApiClientError, apiRequest } from './api-client';

export type ResourceSnapshot<T> = Readonly<{ data: T | null; error: string | null; updatedAt: number }>;
const EMPTY: ResourceSnapshot<never> = Object.freeze({ data: null, error: null, updatedAt: 0 });
const FRESH_MS = 15_000;
const MAX_ENTRIES = 48;

type Entry = {
  snapshot: ResourceSnapshot<unknown>;
  listeners: Set<() => void>;
  request?: Promise<void>;
  controller?: AbortController;
  revision: number;
  stale: boolean;
};

export class WorkspaceResourceCache {
  private scope: string | null = null;
  private entries = new Map<string, Entry>();

  constructor(private readonly request = apiRequest, private readonly onUnauthorized = () => {}) {}

  setScope(scope: string | null) {
    if (scope === this.scope) return;
    this.scope = scope;
    const old = [...this.entries.values()];
    this.entries.clear();
    for (const entry of old) {
      entry.revision++;
      entry.controller?.abort();
      for (const listener of entry.listeners) listener();
    }
  }

  private entry(url: string) {
    let entry = this.entries.get(url);
    if (!entry) {
      entry = { snapshot: EMPTY, listeners: new Set(), revision: 0, stale: true };
      this.entries.set(url, entry);
      if (this.entries.size > MAX_ENTRIES) {
        for (const [key, value] of this.entries) {
          if (key !== url && !value.listeners.size && !value.request) {
            this.entries.delete(key);
            if (this.entries.size <= MAX_ENTRIES) break;
          }
        }
      }
    }
    return entry;
  }

  snapshot<T>(scope: string | null, url: string): ResourceSnapshot<T> {
    if (!scope || scope !== this.scope) return EMPTY;
    return (this.entries.get(url)?.snapshot ?? EMPTY) as ResourceSnapshot<T>;
  }

  subscribe(scope: string | null, url: string, listener: () => void) {
    if (!scope || scope !== this.scope) return () => {};
    const entry = this.entry(url);
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }

  invalidate(predicate: (url: string) => boolean = () => true) {
    for (const [url, entry] of this.entries) {
      if (!predicate(url)) continue;
      entry.stale = true;
      entry.revision++;
      entry.controller?.abort();
      entry.request = undefined;
      entry.controller = undefined;
    }
  }

  refreshSubscribed(scope: string | null) {
    for (const [url, entry] of this.entries) {
      if (entry.listeners.size) void this.load(scope, url);
    }
  }

  load(scope: string | null, url: string, force = false): Promise<void> {
    if (!scope || scope !== this.scope) return Promise.resolve();
    const entry = this.entry(url);
    if (entry.request) return entry.request;
    if (!force && !entry.stale && !entry.snapshot.error && Date.now() - entry.snapshot.updatedAt < FRESH_MS) return Promise.resolve();
    const revision = entry.revision;
    const controller = new AbortController();
    entry.controller = controller;
    const current = () => this.scope === scope && this.entries.get(url) === entry && entry.revision === revision;
    const emit = () => { for (const listener of entry.listeners) listener(); };
    if (entry.snapshot.error) {
      entry.snapshot = { ...entry.snapshot, error: null };
      emit();
    }
    const pending = Promise.resolve().then(async () => {
      try {
        const data = await this.request<unknown>(url, { signal: controller.signal }, scope);
        if (!current()) return;
        entry.snapshot = { data, error: null, updatedAt: Date.now() };
        entry.stale = false;
        emit();
      } catch (error) {
        if (!current() || controller.signal.aborted) return;
        const denied = error instanceof ApiClientError && [401, 403, 404, 409].includes(error.status);
        entry.snapshot = {
          data: denied ? null : entry.snapshot.data,
          updatedAt: denied ? 0 : entry.snapshot.updatedAt,
          error: error instanceof Error ? error.message : 'Unable to load workspace data.',
        };
        entry.stale = true;
        emit();
        if (error instanceof ApiClientError && (error.status === 401 || error.code === 'SESSION_CHANGED')) this.onUnauthorized();
      } finally {
        if (current()) { entry.request = undefined; entry.controller = undefined; }
      }
    });
    entry.request = pending;
    return pending;
  }
}

export function resourceForNavigation(href: string) {
  const path = href.split('?')[0] ?? '';
  if (path === '/overview') return '/api/dashboard';
  if (path === '/projects') return '/api/projects';
  if (path === '/canvas') return '/api/canvas';
  if (path === '/my-work') return '/api/my-work';
  if (path === '/team') return '/api/team';
  if (path === '/settings') return '/api/team?view=directory';
  const project = /^\/projects\/([^/]+)(?:\/setup)?$/.exec(path);
  return project ? '/api/projects/' + project[1] : null;
}
