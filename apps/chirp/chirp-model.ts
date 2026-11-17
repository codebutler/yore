// chirp-model.ts — pure, view-agnostic helpers for the Chirp microblog. No
// DOM / storage / network imports so it stays bun-testable (chirp-model.test.ts)
// and loads cleanly headless. The reactive store (store.ts) and the toolkit
// view (view.ts) consume these; the real feed/protocol logic lives in
// `service/`.

/** Max characters in a chirp (matches the classic composer's maxlength). */
export const MAX_CHARS = 280;

/** Characters remaining for a composer of the given text. */
export function charsLeft(text: string): number {
  return MAX_CHARS - text.length;
}

/** First 8 hex chars of a pubkey as its short handle; a placeholder if empty. */
export function shortPubkey(pk: string | null | undefined): string {
  return pk ? pk.slice(0, 8) : "????????";
}

/** A compact relative-time label ("12s" / "5m" / "3h" / "2d") for a ms
 *  timestamp, measured against `nowMs`. Never negative. */
export function relTime(tsMs: number, nowMs: number): string {
  const secs = Math.max(0, Math.round((nowMs - tsMs) / 1000));
  if (secs < 60) return `${String(secs)}s`;
  if (secs < 3600) return `${String(Math.floor(secs / 60))}m`;
  if (secs < 86400) return `${String(Math.floor(secs / 3600))}h`;
  return `${String(Math.floor(secs / 86400))}d`;
}

/** The px- glyph class for each notification kind. */
export const NOTIF_GLYPH: Record<string, string> = {
  reply: "px-message",
  like: "px-heart",
  repost: "px-repeat",
  mention: "px-at-sign",
};

/** The verb phrase for each notification kind. */
export const NOTIF_VERB: Record<string, string> = {
  reply: "replied to you",
  like: "liked your post",
  repost: "reposted you",
  mention: "mentioned you",
};

/** Truncate a notification snippet to 140 chars with an ellipsis. */
export function snippet(text: string): string {
  return text.length > 140 ? text.slice(0, 140) + "…" : text;
}

/** Strip the leading http(s):// from a profile link for display. */
export function linkLabel(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}
