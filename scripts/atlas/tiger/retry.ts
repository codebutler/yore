// Retry-with-backoff for the Census archive's soft failures: an HTTP 200 whose
// body is empty, garbage or truncated passes curl's own --retry (which only
// sees transport errors and 5xx), so the caller validates the body and asks
// this to try again. Headless and dependency-free.

export interface RetryOptions {
  /** Attempts in all (the first try included). */
  tries?: number;
  /** Wait before attempt 2, doubled per attempt, capped at `maxMs`. */
  baseMs?: number;
  maxMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each wait. */
  onRetry?: (attempt: number, waitMs: number, error: Error) => void;
}

/** The result of `fn`, calling it again (after a pause) each time it throws, up to `tries`. */
export async function withRetries<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const tries = opts.tries ?? 6;
  const base = opts.baseMs ?? 5000;
  const max = opts.maxMs ?? 60000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (e) {
      if (attempt >= tries) throw e;
      const wait = Math.min(max, base * 2 ** (attempt - 1));
      opts.onRetry?.(attempt, wait, e as Error);
      await sleep(wait);
    }
  }
}

/** The county FIPS codes a directory listing names for state `st`, sorted; throws on none. */
export function parseCounties(listing: string, st: string, what: string): string[] {
  const codes = new Set<string>();
  for (const m of listing.matchAll(/(?:tgr)?(\d{5})\.zip/gi))
    if (m[1]?.startsWith(st)) codes.add(m[1]);
  if (codes.size === 0)
    throw new Error(
      `${what}: the archive lists no counties (${String(listing.length)} bytes: ${JSON.stringify(listing.slice(0, 300))})`,
    );
  return [...codes].sort();
}

/**
 * `url` on the first try; each later try adds a query the archive ignores.
 * The Census archive's firewall answers a throttled request with a "Request
 * Rejected" page (HTTP 200) that its edge then caches for hours under the
 * plain URL, so asking for the same URL again gets the same page.
 */
export function retryUrl(url: string, attempt: number): string {
  return attempt <= 1 ? url : `${url}${url.includes("?") ? "&" : "?"}retry=${String(attempt)}`;
}

/**
 * Fetch (`fetch(attempt)`) and check what came back, retrying both. A copy
 * that fails the check — however it fails — is dropped before the next try,
 * so a cached file never shadows a fresh fetch.
 */
export async function fetchChecked<T>(
  fetch: (attempt: number) => Promise<T>,
  check: (got: T) => Promise<void>,
  drop: (got: T) => void,
  opts: RetryOptions = {},
): Promise<T> {
  return withRetries(async (attempt) => {
    const got = await fetch(attempt);
    try {
      await check(got);
    } catch (e) {
      drop(got);
      throw e;
    }
    return got;
  }, opts);
}

/** Fetch a county listing (`fetchListing(attempt)`), retrying while it parses to no counties. */
export async function listCounties(
  fetchListing: (attempt: number) => Promise<string>,
  st: string,
  what: string,
  opts: RetryOptions = {},
): Promise<string[]> {
  return withRetries(async (attempt) => parseCounties(await fetchListing(attempt), st, what), opts);
}
