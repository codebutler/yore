// sdk/system/nostr/internal/mock.ts — ?mocknostr=1 in-memory NDK stand-in for CI/Playwright.
// Publishes land in a shared event list; subscribe filters scan that list
// and emit matching events. No WebSockets.

import { bytesToHex } from "../../../std/hex.ts";
import { ownTestNetwork } from "../../yorenet/internal/relays.ts";

export interface MockNostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

type Filter = {
  kinds?: number[];
  authors?: string[];
  ids?: string[];
  since?: number;
  until?: number;
  limit?: number;
  "#p"?: string[];
  "#e"?: string[];
  "#t"?: string[];
};

const events: MockNostrEvent[] = [];
const listeners = new Set<(ev: MockNostrEvent) => void>();

/** Whether Nostr stays in memory: asked for, or on a desktop under test. The
 *  test's own relay is not used, as NDK goes on from any relay to those it
 *  reads of (the authors' own, the hints in a note). */
export function isMockNostrEnabled(): boolean {
  if (ownTestNetwork()) return true;
  try {
    if (typeof location === "undefined") return false;
    return new URLSearchParams(location.search).get("mocknostr") === "1";
  } catch {
    return false;
  }
}

export function mockReset(): void {
  events.length = 0;
  listeners.clear();
}

export function mockInject(ev: MockNostrEvent): void {
  events.push(ev);
  for (const fn of listeners) {
    try {
      fn(ev);
    } catch (e) {
      console.warn("[mocknostr] listener", e);
    }
  }
}

export function mockAll(): MockNostrEvent[] {
  return events.slice();
}

function matches(ev: MockNostrEvent, f: Filter): boolean {
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.ids && !f.ids.includes(ev.id)) return false;
  if (f.since != null && ev.created_at < f.since) return false;
  if (f.until != null && ev.created_at > f.until) return false;
  if (f["#p"]) {
    const ps = ev.tags.filter((t) => t[0] === "p").map((t) => t[1]);
    if (!f["#p"].some((p) => ps.includes(p))) return false;
  }
  if (f["#e"]) {
    const es = ev.tags.filter((t) => t[0] === "e").map((t) => t[1]);
    if (!f["#e"].some((e) => es.includes(e))) return false;
  }
  if (f["#t"]) {
    const ts = ev.tags.filter((t) => t[0] === "t").map((t) => t[1]);
    if (!f["#t"].some((t) => ts.includes(t))) return false;
  }
  return true;
}

async function eventId(ev: Omit<MockNostrEvent, "id" | "sig">): Promise<string> {
  const payload = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(digest));
}

export interface MockPool {
  publish(
    ev: Omit<MockNostrEvent, "id" | "sig"> & { id?: string; sig?: string },
  ): Promise<MockNostrEvent>;
  subscribe(filters: Filter[], onEvent: (ev: MockNostrEvent) => void): () => void;
  query(filters: Filter[]): MockNostrEvent[];
}

export function createMockPool(opts: {
  pubkey: string;
  sign: (id: string) => Promise<string>;
}): MockPool {
  return {
    async publish(partial) {
      const base = {
        pubkey: partial.pubkey || opts.pubkey,
        created_at: partial.created_at || Math.floor(Date.now() / 1000),
        kind: partial.kind,
        tags: partial.tags,
        content: partial.content || "",
      };
      const id = partial.id || (await eventId(base));
      const sig = partial.sig || (await opts.sign(id));
      const full: MockNostrEvent = { ...base, id, sig };
      mockInject(full);
      return full;
    },
    subscribe(filters, onEvent) {
      const handler = (ev: MockNostrEvent) => {
        if (filters.some((f) => matches(ev, f))) onEvent(ev);
      };
      listeners.add(handler);
      // Replay matching history once.
      for (const ev of events) handler(ev);
      return () => listeners.delete(handler);
    },
    query(filters) {
      let out = events.filter((ev) => filters.some((f) => matches(ev, f)));
      out.sort((a, b) => b.created_at - a.created_at);
      const limit = Math.min(...filters.map((f) => f.limit || 500));
      if (limit) out = out.slice(0, limit);
      return out;
    },
  };
}
