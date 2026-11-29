import { defined } from "../invariants.ts";
// An in-memory Nostr for tests: publish / query / subscribe / DMs with no
// relays, like the desktop's ?mocknostr=1 pool. Events match filters by
// kinds, authors, ids, since/until, tags and limit. Not imported by app code.

import { implement, stub } from "../bindings/define.ts";
import { Nostr } from "../generated/system/nostr/Nostr.ts";
import { NostrSubscription } from "../generated/system/nostr/NostrSubscription.ts";
import { bindings as nostrBindings } from "../generated/system/nostr/host.ts";
import type { DirectMessage, NostrNote } from "../../system/nostr.ts";

/** A filter as a script passes it: any field may be null. */
type ScriptFilter = {
  readonly kinds?: readonly number[] | null;
  readonly authors?: readonly string[] | null;
  readonly ids?: readonly string[] | null;
  readonly since?: number | null;
  readonly until?: number | null;
  readonly limit?: number | null;
  readonly taggedPubkeys?: readonly string[] | null;
  readonly taggedEvents?: readonly string[] | null;
  readonly hashtags?: readonly string[] | null;
  readonly search?: string | null;
};

function matches(n: NostrNote, f: ScriptFilter): boolean {
  const tagged = (name: string, want: readonly string[] | null | undefined) =>
    !want || n.tags.some((t) => t[0] === name && want.includes(t[1] ?? ""));
  return (
    (!f.kinds || f.kinds.includes(n.kind)) &&
    (!f.authors || f.authors.includes(n.pubkey)) &&
    (!f.ids || f.ids.includes(n.id)) &&
    (f.since == null || n.createdAt >= f.since) &&
    (f.until == null || n.createdAt <= f.until) &&
    tagged("p", f.taggedPubkeys) &&
    tagged("e", f.taggedEvents) &&
    tagged("t", f.hashtags) &&
    (f.search == null || n.content.includes(f.search))
  );
}

/** The Nostr binding over one in-memory network, as the account `pubkey`. */
export function createTestNostr(pubkey: string): ReturnType<typeof stub<typeof Nostr>> {
  return createTestNostrNetwork(pubkey).binding;
}

/** One in-memory Nostr network, as the account `pubkey`. */
export interface TestNostr {
  readonly binding: ReturnType<typeof stub<typeof Nostr>>;
  /** Forgets every note, DM, subscription and DM watch (between tests). */
  reset(): void;
}

/** The Nostr binding over one in-memory network, and a way to empty it. */
export function createTestNostrNetwork(pubkey: string): TestNostr {
  const events: NostrNote[] = [];
  const subs = new Set<{ filters: readonly ScriptFilter[]; fn: (n: NostrNote) => void }>();
  const dms: DirectMessage[] = [];
  const dmWatches = new Set<(m: DirectMessage) => void>();
  let seq = 0;
  const hex = (n: number) => n.toString(16).padStart(64, "0");
  const subscription = (stop: () => void) => {
    let active = true;
    return implement(NostrSubscription, {
      props: { active: { get: () => active } },
      methods: {
        cancel: () => {
          active = false;
          stop();
        },
      },
    });
  };
  const select = (filters: readonly ScriptFilter[]) =>
    filters.flatMap((f) => {
      const hits = events.filter((n) => matches(n, f));
      return f.limit == null ? hits : hits.slice(-f.limit);
    });
  const real = defined(
    nostrBindings.find((b) => b.desc === Nostr),
    "nostrBindings.find((b) => b.desc === Nostr) must exist",
  ).impl as ReturnType<typeof stub<typeof Nostr>>["impl"];

  const binding = stub(Nostr, {
    ...real,
    account: () => ({ pubkey, npub: "npub1" + pubkey.slice(0, 58), mock: true }),
    publish: ({ event }) => {
      seq += 1;
      const n: NostrNote = {
        id: hex(seq),
        pubkey,
        createdAt: event.createdAt ?? 1_700_000_000 + seq,
        kind: event.kind,
        tags: (event.tags ?? []).map((t) => [...t]),
        content: event.content ?? "",
        sig: "00".repeat(64),
      };
      events.push(n);
      for (const s of subs) if (s.filters.some((f) => matches(n, f))) s.fn(n);
      return n;
    },
    query: ({ filters }) => select(filters),
    subscribe: ({ filters, fn }) => {
      const sub = {
        filters,
        fn: (n: NostrNote) => {
          fn({ note: n });
        },
      };
      for (const n of select(filters)) sub.fn(n);
      subs.add(sub);
      return subscription(() => subs.delete(sub));
    },
    sendDm: ({ to, text }) => {
      seq += 1;
      const m: DirectMessage = { id: hex(seq), from: pubkey, to, text, ts: seq };
      dms.push(m);
      for (const fn of dmWatches) fn(m);
      return m;
    },
    directMessages: ({ withPubkey }) =>
      dms.filter((m) => !withPubkey || m.from === withPubkey || m.to === withPubkey),
    watchDms: ({ fn }) => {
      const watch = (m: DirectMessage) => {
        fn({ message: m });
      };
      dmWatches.add(watch);
      return subscription(() => dmWatches.delete(watch));
    },
    blossomUpload: () => {
      throw new Error("Nostr.blossomUpload: no Blossom server in a test run");
    },
    deleteUpload: () => {},
    uploads: () => [],
    verifyNip05: () => "verified",
  });
  return {
    binding,
    reset() {
      events.length = 0;
      subs.clear();
      dms.length = 0;
      dmWatches.clear();
      seq = 0;
    },
  };
}
