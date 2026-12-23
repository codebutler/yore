// An in-memory microblog for tests: the program's reader runs the real core
// (net/microblog/internal/core.ts) over memory storage, on the same fake
// Nostr network the program's `Nostr` calls reach (test-nostr.ts), so what
// it publishes and what it receives are the events a real desktop's are. A
// test plays other people with `person`. The desktop's real microblog (its
// database, Chirp's list files, the relays) is never touched. Not imported
// by app code.

import { stub, type ServiceBinding } from "../bindings/define.ts";
import { Microblog } from "../generated/net/microblog/Microblog.ts";
import { wrapMicroblogReader } from "../generated/net/microblog/host.ts";
import {
  createBlogCore,
  type BlogCore,
  type BlogRelays,
  type PreparedMedia,
} from "../../net/microblog/internal/core.ts";
import {
  buildDelete,
  buildMetadata,
  buildReaction,
  buildRepost,
  buildTextNote,
  NIP,
} from "../../net/microblog/internal/events.ts";
import { hashBlob, mediaKind, prepareMedia } from "../../net/microblog/internal/media.ts";
import { mimeForName } from "../../system/files/internal/mime.ts";
import { readerFor } from "../../net/microblog/internal/reader.ts";
import { testBlogDeps } from "../../net/microblog/internal/testing.ts";
import { fakePubkey } from "./test-delivery.ts";
import type { TestNostr, TestNostrAccount } from "./test-nostr.ts";

/** Somebody else on the test's microblog. Each act resolves to its id. */
export interface TestBlogger {
  readonly name: string;
  readonly pubkey: string;
  post(text: string): string;
  reply(id: string, text: string): string;
  like(id: string): void;
  repost(id: string, comment: string): string;
  remove(id: string): void;
  message(text: string): void;
}

/** One fake microblog: the program's reader, and the people a test plays. */
export interface TestMicroblog {
  readonly binding: ServiceBinding<typeof Microblog>;
  /** Somebody called `name` (the same person each time). */
  person(name: string): TestBlogger;
  /** The notes the program's user has posted, oldest first. */
  posted(): { readonly id: string; readonly text: string }[];
  /** Resolves once the program's microblog is quiet. */
  settle(): Promise<void>;
  /** Settles when something is under way: true when something was. */
  drain(): Promise<boolean>;
  /** Stops it and empties its storage (between tests). */
  reset(): void;
}

export interface TestMicroblogOptions {
  /** The program's user. */
  readonly user: { readonly pubkey: string; readonly screenName: string };
  readonly nostr: TestNostr;
  /** The test's clock (ms). */
  readonly now: () => number;
  /** Reads a file the program attaches. */
  readonly prepare?: (path: string) => Promise<PreparedMedia>;
}

/** A test's file, as an attachment: its bytes are its text. */
export async function prepareTestMedia(text: string, path: string): Promise<PreparedMedia> {
  const bytes = new TextEncoder().encode(text);
  const { blob, ...media } = await prepareTestBlob(new Blob([bytes], { type: mimeForName(path) }));
  return { ...media, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

/** No picture decoder in a test: a picture goes as it is, with no size. */
async function prepareTestBlob(blob: Blob) {
  if (mediaKind(blob.type) !== "image") return prepareMedia(blob);
  return { blob, mime: blob.type, hash: await hashBlob(blob) };
}

/** How many turns `settle` waits before it gives up. */
const SETTLE_TURNS = 500;

const turn = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/** The fake network as the core uses relays. */
export function testRelays(account: TestNostrAccount): BlogRelays {
  const cancelling = (cancel: () => void) => Promise.resolve({ cancel });
  return {
    publish: (event) => Promise.resolve(account.publish(event)),
    query: (filters) => Promise.resolve(account.query(filters)),
    subscribe: (filters, fn) => cancelling(account.subscribe(filters, fn)),
    upload: (bytes) => Promise.resolve(`https://media.test/${String(bytes.length)}`),
    setRelays: () => Promise.resolve(),
    messages: (pubkey) => Promise.resolve(account.messages(pubkey)),
    sendMessage(pubkey, text) {
      account.sendMessage(pubkey, text);
      return Promise.resolve();
    },
    watchMessages: (fn) => cancelling(account.watchMessages(fn)),
  };
}

export function createTestMicroblog(options: TestMicroblogOptions): TestMicroblog {
  const { user, nostr, now } = options;
  let core: BlogCore | null = null;
  const people = new Map<string, TestBlogger>();

  const programCore = (): BlogCore =>
    (core ??= createBlogCore(
      testBlogDeps({
        ...user,
        relays: testRelays(nostr.as(user.pubkey, now)),
        now,
        ...(options.prepare ? { prepare: options.prepare } : {}),
      }),
    ));

  const binding = stub(Microblog, {
    open: async (_a, c) => {
      const opened = programCore();
      await opened.start();
      // The core lives until the test ends, as the desktop's storage does.
      return wrapMicroblogReader.wrap(
        readerFor({ core: opened, release: () => {}, signal: c.signal }),
      );
    },
  });

  const settle = async () => {
    for (let i = 0; i < SETTLE_TURNS; i++) {
      if (!core?.busy()) return;
      await turn();
    }
    throw new Error("The microblog did not settle: it is still busy");
  };

  return {
    binding,
    settle,
    posted: () =>
      nostr
        .as(user.pubkey, now)
        .query([{ kinds: [NIP.TEXT], authors: [user.pubkey] }])
        .map((note) => ({ id: note.id, text: note.content, at: note.createdAt }))
        .sort((a, b) => a.at - b.at)
        .map(({ id, text }) => ({ id, text })),
    async drain() {
      if (!core?.busy()) return false;
      await settle();
      return true;
    },
    person(name) {
      const known = people.get(name);
      if (known) return known;
      const pubkey = fakePubkey(name);
      const account = nostr.as(pubkey, now);
      const card = { name, bio: "", picture: "", nip05: "", website: "" };
      account.publish(buildMetadata(card));
      const authorOf = (id: string): string => {
        const note = account.query([{ ids: [id] }])[0];
        if (!note) throw new Error(`There is no chirp ${id}.`);
        return note.pubkey;
      };
      const person: TestBlogger = {
        name,
        pubkey,
        post: (text) => account.publish(buildTextNote({ text })).id,
        reply: (id, text) =>
          account.publish(buildTextNote({ text, replyTo: id, mentions: [authorOf(id)] })).id,
        like(id) {
          account.publish(buildReaction(id, authorOf(id)));
        },
        repost: (id, comment) => account.publish(buildRepost(id, authorOf(id), comment)).id,
        remove(id) {
          account.publish(buildDelete([id]));
        },
        message(text) {
          account.sendMessage(user.pubkey, text);
        },
      };
      people.set(name, person);
      return person;
    },
    reset() {
      core?.stop();
      core = null;
      people.clear();
    },
  };
}
