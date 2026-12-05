/**
 * Typed, actionable failures for literature / web search.
 *
 * A dead search backend (429, 503, DNS failure) used to look exactly like a
 * successful search that matched nothing: both handed `[]` back to the model,
 * which then concluded that no evidence exists. Search code now throws a
 * {@link SearchUnavailableError} for a real failure and reserves `[]` for a
 * live backend that genuinely returned no matches.
 */

export type SearchFailureKind =
  | 'rate_limited'
  | 'blocked'
  | 'network'
  | 'server'
  | 'timeout'
  | 'unknown';

export interface SearchFailureInput {
  status?: number;
  message?: string;
}

/** `httpRequest` throws `HTTP 503`-style messages instead of carrying a status. */
const STATUS_IN_MESSAGE = /\bHTTP\s+(\d{3})\b/i;

function statusFromMessage(message: string | undefined): number | undefined {
  if (!message) return undefined;
  const m = STATUS_IN_MESSAGE.exec(message);
  if (!m || m[1] === undefined) return undefined;
  const parsed = Number.parseInt(m[1], 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Pure classification of a search failure. No I/O, no logging: the same input
 * always yields the same kind, so tests and callers can branch on it.
 */
export function classifySearchFailure(input: SearchFailureInput): SearchFailureKind {
  const status = typeof input.status === 'number' ? input.status : statusFromMessage(input.message);

  if (status !== undefined) {
    if (status === 429) return 'rate_limited';
    if (status === 401 || status === 403 || status === 451) return 'blocked';
    if (status >= 500 && status <= 599) return 'server';
  }

  const msg = (input.message || '').toLowerCase();
  if (/timeout|timed out|etimedout|abort(ed)?\b/.test(msg)) return 'timeout';
  if (/enotfound|eai_again|econnrefused|econnreset|socket|fetch failed/.test(msg)) return 'network';
  if (/forbidden|unauthori[sz]ed|captcha|blocked/.test(msg)) return 'blocked';
  return 'unknown';
}

export interface SearchUnavailableOptions {
  /** Original error, kept for logging; never shown to the model. */
  cause?: unknown;
}

/** A search backend failed. Never thrown for a genuine "no matches". */
export class SearchUnavailableError extends Error {
  readonly source: string;
  readonly kind: SearchFailureKind;
  /** Human-readable failure detail (status, transport message) without the prefix. */
  readonly detail: string;

  constructor(source: string, kind: SearchFailureKind, detail: string, options?: SearchUnavailableOptions) {
    super(`${source} search unavailable (${kind}): ${detail}`);
    this.name = 'SearchUnavailableError';
    this.source = source;
    this.kind = kind;
    this.detail = detail;
    // `Error.cause` needs lib ES2022; assign it explicitly so it survives
    // the ES2020 target and stays non-enumerable like the built-in.
    if (options && options.cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
  }
}

export function isSearchUnavailable(e: unknown): e is SearchUnavailableError {
  if (e instanceof SearchUnavailableError) return true;
  // Defensive: a compiled duplicate of this module (two bundles) still has the
  // same shape, so structurally identical errors stay recognisable.
  if (!(e instanceof Error)) return false;
  const candidate = e as Partial<SearchUnavailableError>;
  return (
    e.name === 'SearchUnavailableError' &&
    typeof candidate.source === 'string' &&
    typeof candidate.kind === 'string'
  );
}

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Wrap any thrown value into a typed failure for `source`. */
export function toSearchUnavailable(
  source: string,
  e: unknown,
  kindOverride?: SearchFailureKind,
): SearchUnavailableError {
  if (isSearchUnavailable(e)) return e;
  const message = messageOf(e);
  const kind = kindOverride ?? classifySearchFailure({ message });
  return new SearchUnavailableError(source, kind, message || 'request failed', { cause: e });
}

/**
 * Every source failed: name each one with its kind so the caller (and the
 * model) can see which backend is down and how.
 */
export function aggregateSearchFailure(
  source: string,
  failures: SearchUnavailableError[],
): SearchUnavailableError {
  const kinds = new Set(failures.map(f => f.kind));
  const kind: SearchFailureKind = failures.length > 0 && kinds.size === 1 ? failures[0]!.kind : 'unknown';
  const detail = failures.map(f => `${f.source} (${f.kind}): ${f.detail}`).join('; ');
  return new SearchUnavailableError(source, kind, `all sources failed. ${detail}`, {
    cause: failures[0],
  });
}
