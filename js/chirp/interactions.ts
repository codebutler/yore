// Pure derivation of interaction state from a flat event list. No DOM /
// storage / network — bun-testable. The caller passes all known events
// (e.g. [...knownEvents.values()]); these helpers filter/aggregate.

import type { ChirpEvent } from "../../apps/chirp/store.js";

export function likesFor(events: ChirpEvent[], postId: string): string[] {
  const authors = new Set<string>();
  for (const e of events) if (e.kind === "like" && e.target === postId) authors.add(e.author);
  return [...authors];
}

export function likedBy(events: ChirpEvent[], postId: string, pubkey: string): boolean {
  return events.some((e) => e.kind === "like" && e.target === postId && e.author === pubkey);
}

export function repostsFor(events: ChirpEvent[], postId: string): ChirpEvent[] {
  return events.filter((e) => e.kind === "repost" && e.target === postId);
}

export function repliesTo(events: ChirpEvent[], postId: string): ChirpEvent[] {
  return events
    .filter((e) => e.kind === "post" && e.replyTo === postId)
    .sort((a, b) => a.ts - b.ts);
}

export function topLevelPosts(events: ChirpEvent[]): ChirpEvent[] {
  return events.filter((e) => e.kind === "post" && !e.replyTo).sort((a, b) => b.ts - a.ts);
}
