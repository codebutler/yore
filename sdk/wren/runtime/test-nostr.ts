import { defined } from "../invariants.ts";
// An in-memory Nostr for tests: publish / query / subscribe / DMs with no
// relays, like the desktop's ?mocknostr=1 pool. Events match filters by
// kinds, authors, ids, since/until, tags and limit. Not imported by app code.

import { implement, stub } from "../bindings/define.ts";
import { Nostr } from "../generated/system/nostr/Nostr.ts";
import { NostrSubscription } from "../generated/system/nostr/NostrSubscription.ts";
import { bindings as nostrBindings } from "../generated/system/nostr/host.ts";
import type { DirectMessage, NostrEvent, NostrFilter, NostrNote } from "../../system/nostr.ts";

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

/** An event as a script passes it: any field but its kind may be null. */
interface ScriptEvent {
  readonly kind: number;
  readonly content?: string | null | undefined;
  readonly tags?: readonly (readonly string[])[] | null | undefined;
}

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

/** One account on an in-memory Nostr network. */
export interface TestNostrAccount {
  publish(event: NostrEvent): NostrNote;
  query(filters: readonly NostrFilter[]): NostrNote[];
  /** Gives what is there, then what comes; returns how to stop. */
  subscribe(filters: readonly NostrFilter[], fn: (note: NostrNote) => void): () => void;
  /** This account's messages, with one other when `pubkey` says who; newest first. */
  messages(pubkey: string): DirectMessage[];
  sendMessage(to: string, text: string): DirectMessage;
  /** Runs `fn` with who sent each message this account is part of. */
  watchMessages(fn: (from: string) => void): () => void;
}

/** One in-memory Nostr network, as the account `pubkey`. */
export interface TestNostr {
  readonly binding: ReturnType<typeof stub<typeof Nostr>>;
  /** The network as another account uses it: another fake's service (the
   *  microblog), or somebody a test plays. `now` dates what it sends (ms). */
  as(pubkey: string, now: () => number): TestNostrAccount;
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
  /** Puts a signed note on the network: whoever subscribed hears it. */
  const deliver = (note: NostrNote): NostrNote => {
    events.push(note);
    for (const s of subs) if (s.filters.some((f) => matches(note, f))) s.fn(note);
    return note;
  };
  const signed = (author: string, event: ScriptEvent, createdAt: number): NostrNote => ({
    id: hex(seq),
    pubkey: author,
    createdAt,
    kind: event.kind,
    tags: (event.tags ?? []).map((t) => [...t]),
    content: event.content ?? "",
    sig: "00".repeat(64),
  });
  const listen = (filters: readonly ScriptFilter[], fn: (n: NostrNote) => void) => {
    const sub = { filters, fn };
    for (const n of select(filters)) fn(n);
    subs.add(sub);
    return () => {
      subs.delete(sub);
    };
  };
  const mail = (from: string, to: string, text: string, ts: number): DirectMessage => {
    const m: DirectMessage = { id: hex(seq), from, to, text, ts };
    dms.push(m);
    for (const fn of dmWatches) fn(m);
    return m;
  };
  /** The newest second used: two notes of one second still have an order. */
  let lastSecond = 0;
  const as = (account: string, now: () => number): TestNostrAccount => ({
    publish(event) {
      seq += 1;
      lastSecond = Math.max(Math.floor(now() / 1000), lastSecond + 1);
      return deliver(signed(account, event, event.createdAt ?? lastSecond));
    },
    query: (filters) => select(filters),
    subscribe: listen,
    messages: (other) =>
      dms
        .filter((m) => m.from === account || m.to === account)
        .filter((m) => !other || m.from === other || m.to === other)
        .reverse(),
    sendMessage(to, text) {
      seq += 1;
      return mail(account, to, text, now());
    },
    watchMessages(fn) {
      const watch = (m: DirectMessage) => {
        if (m.from === account || m.to === account) fn(m.from);
      };
      dmWatches.add(watch);
      return () => {
        dmWatches.delete(watch);
      };
    },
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
      return deliver(signed(pubkey, event, event.createdAt ?? 1_700_000_000 + seq));
    },
    query: ({ filters }) => select(filters),
    subscribe: ({ filters, fn }) => {
      const stop = listen(filters, (n) => {
        fn({ note: n });
      });
      return subscription(stop);
    },
    sendDm: ({ to, text }) => {
      seq += 1;
      return mail(pubkey, to, text, seq);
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
    as,
    reset() {
      events.length = 0;
      subs.clear();
      dms.length = 0;
      dmWatches.clear();
      seq = 0;
      lastSecond = 0;
    },
  };
}
