// gecko/poller.ts — location/title polling heuristics for the MVP.
//
// Native location callbacks and fallback polls share this state. Poll results
// must not overwrite a newer callback while their asynchronous eval was pending.
//
// Contract (ticket #875):
//   • location change *during* a host-issued load (before it settles) → redirect
//     (patch the current history entry)
//   • location change *after* the load has settled (in-page link, etc.) → navigate
//     (append a history entry)
//   • first sample after a load seeds state without emitting either

export type LocationChangeKind = "same" | "redirect" | "navigate" | "seed";

export interface PollState {
  /** True between noteLoadStarted and noteLoadSettled. */
  loading: boolean;
  /** Last seen absolute href (engine URL). */
  href: string | null;
  title: string | null;
  revision: number;
}

export function createPollState(): PollState {
  return { loading: false, href: null, title: null, revision: 0 };
}

/** Call when the host issues engine.load(url). */
export function noteLoadStarted(state: PollState): void {
  state.loading = true;
  state.revision++;
  // Drop the prior href so the first sample of this load is a seed, not a
  // false redirect against the previous page.
  state.href = null;
}

/** Call when load() + firstPaint have completed (or failed). */
export function noteLoadSettled(state: PollState): void {
  state.loading = false;
}

/**
 * Classify a freshly polled href against prior state.
 * Updates state.href when the href is new.
 */
export function classifyLocationChange(state: PollState, href: unknown): LocationChangeKind {
  // Public polling helpers retain native foreign-value coercion and its errors.
  // oxlint-disable-next-line typescript/no-base-to-string
  const next = String(href || "");
  if (!next) return "same";
  if (state.href === next) return "same";
  state.revision++;
  if (state.href == null) {
    state.href = next;
    return "seed";
  }
  state.href = next;
  return state.loading ? "redirect" : "navigate";
}

/** A delayed poll is valid only if no location change/load began since it started. */
export function classifyLocationSample(
  state: PollState,
  href: unknown,
  revision: number,
): LocationChangeKind | null {
  return revision === state.revision ? classifyLocationChange(state, href) : null;
}

/** Update title; returns true when it changed. */
export function noteTitle(state: PollState, title: unknown): boolean {
  // Keep nullish defaulting distinct from the location helper's falsy default.
  // oxlint-disable-next-line typescript/no-base-to-string
  const next = String(title ?? "");
  if (state.title === next) return false;
  state.title = next;
  return true;
}

/** JS snippets evaluated in the content global via evalChrome. */
export const EVAL_LOCATION = "String(location.href)";
export const EVAL_TITLE = "String(document.title || '')";
