// Pure derivation of interaction state from a flat event list. No DOM /
// storage / network — bun-testable. The caller passes all known events
// (e.g. [...knownEvents.values()]); these helpers filter/aggregate.

export function likesFor(events, postId) {
  const authors = new Set();
  for (const e of events) if (e.kind === "like" && e.target === postId) authors.add(e.author);
  return [...authors];
}

export function likedBy(events, postId, pubkey) {
  return events.some((e) => e.kind === "like" && e.target === postId && e.author === pubkey);
}

export function repostsFor(events, postId) {
  return events.filter((e) => e.kind === "repost" && e.target === postId);
}

export function repliesTo(events, postId) {
  return events
    .filter((e) => e.kind === "post" && e.replyTo === postId)
    .sort((a, b) => a.ts - b.ts);
}

export function topLevelPosts(events) {
  return events.filter((e) => e.kind === "post" && !e.replyTo).sort((a, b) => b.ts - a.ts);
}
