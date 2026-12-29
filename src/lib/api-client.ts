export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly fieldErrors: Record<string, string>;

  constructor(status: number, code: string, message: string, fieldErrors?: Record<string, string>) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors ?? {};
  }
}

export function actorResourceScope(actor: { workspaceId: string; id: string; workspaceRole: string } | null | undefined) {
  return actor ? [actor.workspaceId, actor.id, actor.workspaceRole].join(':') : null;
}

export async function apiRequest<T>(url: string, init?: RequestInit, expectedScope?: string): Promise<T> {
  const headers = new Headers(init?.headers);
  if (expectedScope) headers.set('X-Cadence-Expected-Scope', expectedScope);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    headers,
    cache: 'no-store',
  });

  const payload = (await response.json().catch(() => null)) as
    | { data?: T; error?: { code?: string; message?: string; fieldErrors?: Record<string, string> } }
    | null;

  if (!response.ok) {
    throw new ApiClientError(
      response.status,
      payload?.error?.code ?? 'REQUEST_FAILED',
      payload?.error?.message ?? `Request failed (${response.status}).`,
      payload?.error?.fieldErrors
    );
  }

  if (expectedScope && response.headers.get('X-Cadence-Scope') !== expectedScope) {
    throw new ApiClientError(409, 'SESSION_CHANGED', 'Your workspace session changed. Refreshing permissions.');
  }

  if (!payload || !('data' in payload)) {
    throw new ApiClientError(500, 'INVALID_RESPONSE', 'Server returned an unexpected response.');
  }

  if (typeof window !== 'undefined' && init?.method && !['GET', 'HEAD'].includes(init.method.toUpperCase())) {
    window.dispatchEvent(new CustomEvent('cadence:mutation', { detail: url }));
  }
  return payload.data as T;
}

export function formatShortDate(isoOrDate: string | null): string {
  if (!isoOrDate) return 'No date';
  const normalized = isoOrDate.length === 10 ? `${isoOrDate}T00:00:00Z` : isoOrDate;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return isoOrDate;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return formatShortDate(iso);
}
