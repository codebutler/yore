// How a package host is asked for what it offers now (its latest.json).

/** How long a package's host may take to answer before it counts as not
 *  reachable. Without the Internet the system itself can take a minute and a
 *  half to say so. */
export const HOST_ANSWER_MS = 10_000;

/** `fetch` that gives up after `limit`: its signal ends the request and the
 *  reading of the answer, and the caller goes on even where the request does
 *  not end with it (a name being looked up). */
export function withinLimit(fetchImpl: typeof fetch = fetch, limit = HOST_ANSWER_MS): typeof fetch {
  const ask = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const signal = AbortSignal.timeout(limit);
    const answer = fetchImpl(input, { ...init, signal });
    const late = new Promise<never>((_resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          reject(new Error("The package host did not answer in time"));
        },
        { once: true },
      );
    });
    return Promise.race([answer, late]);
  };
  return ask as typeof fetch;
}

/** A `fetch` that asks nobody: what is known here is all there is. */
export const askNobody = (() =>
  Promise.reject(new Error("The package host was not asked"))) as unknown as typeof fetch;
