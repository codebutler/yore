// Pure derivation of interaction state from a flat event list. No DOM /
// storage / network — bun-testable. The caller passes all known events
// (e.g. [...knownEvents.values()]); these helpers filter/aggregate.

export function likesFor(events: any[], postId: string) {
  const authors = new Set();
  for (const e of events) if (e.kind === "like" && e.target === postId) authors.add(e.author);
  return [...authors];
}

export function likedBy(events: any[], postId: string, pubkey: string) {
  return events.some(
    (e: { kind: string; target: any; author: any }) =>
      e.kind === "like" && e.target === postId && e.author === pubkey,
  );
}

export function repostsFor(events: any[], postId: string) {
  return events.filter(
    (e: { kind: string; target: any }) => e.kind === "repost" && e.target === postId,
  );
}

export function repliesTo(events: any[], postId: string) {
  return events
    .filter((e: { kind: string; replyTo: any }) => e.kind === "post" && e.replyTo === postId)
    .sort((a: { ts: number }, b: { ts: number }) => a.ts - b.ts);
}

export function topLevelPosts(events: any[]) {
  return events
    .filter((e: { kind: string; replyTo: any }) => e.kind === "post" && !e.replyTo)
    .sort((a: { ts: number }, b: { ts: number }) => b.ts - a.ts);
}
