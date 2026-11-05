// Wishlist: saved search queries that re-run periodically and on every
// new peer join, surfacing unread-hit badges in the Search-tab drawer.
//
// Hit counts persist in localStorage (via settings.js). The UI subscribes
// to onChange() to re-render badges.

import * as settings from "./settings.ts";
import * as net from "./net.ts";
import { WISHLIST_RESCAN_MS } from "./protocol.ts";

const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let started = false;

export function subscribe(fn: () => void) {
  subs.add(fn);
  return () => subs.delete(fn);
}
function notify() {
  for (const fn of subs)
    try {
      fn();
    } catch (e) {
      console.warn("[wire/wishlist]", e);
    }
}

export function start() {
  if (started) return;
  started = true;
  // Initial broadcast pass after peers settle.
  setTimeout(scanAll, 2000);
  timer = setInterval(scanAll, WISHLIST_RESCAN_MS);
}

export function stop() {
  started = false;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

// Called externally whenever a fresh peer joins (hello arrived) — the
// new peer might have files matching any saved wish.
export function onPeerJoin() {
  if (started) scanAll();
}

export function add(query: string, kind: string) {
  const list = settings.getWishlist();
  const id = Math.random().toString(36).slice(2, 10);
  list.push({ id, query, kind: kind || null, hits: 0 });
  settings.setWishlist(list);
  notify();
  const latest = list.at(-1);
  if (started && latest) runOne(latest);
}

export function remove(id: string) {
  settings.setWishlist(settings.getWishlist().filter((w) => w.id !== id));
  notify();
}

export function clearHits(id: string) {
  const next = settings.getWishlist().map((w) => (w.id === id ? { ...w, hits: 0 } : w));
  settings.setWishlist(next);
  notify();
}

function scanAll() {
  for (const w of settings.getWishlist()) runOne(w);
}

function runOne(wish: settings.WishlistEntry) {
  let matched = 0;
  const onHit: Parameters<typeof net.search>[2] = (payload) => {
    matched += payload.files?.length || 0;
  };
  net.search(wish.query, wish.kind || null, onHit);
  // Allow the search window to settle, then bump the hit count if we got results.
  setTimeout(() => {
    if (!matched) return;
    const next = settings
      .getWishlist()
      .map((w) => (w.id === wish.id ? { ...w, hits: (w.hits || 0) + matched } : w));
    settings.setWishlist(next);
    notify();
  }, 4000);
}
