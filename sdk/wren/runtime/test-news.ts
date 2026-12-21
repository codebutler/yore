// An in-memory YoreNews for tests: the program's reader runs the real reader
// core (yorenews/internal/core.ts) over memory storage, in a room of its own
// that other test desktops join. A test plays another desktop with `peer`:
// a whole reader core of its own, signing with a key of its own exactly as
// native Beacon does, so what the program publishes and what it receives
// cross the same wire format a real desktop's posts do. RSS feeds load
// through the test's own HTTP stubs (`Fake.http.respond`), a relative feed
// (the Development Blog every reader follows from the start) under
// `https://yore.test/`. The desktop's real YoreNews (its database, its
// subscriptions file, YoreNet) is never touched. Not imported by app code.

import { stub, type ServiceBinding } from "../bindings/define.ts";
import { YoreNews } from "../generated/net/yorenews/YoreNews.ts";
import { wrapNewsReader } from "../generated/net/yorenews/host.ts";
import type { NewsHeadline } from "../../net/yorenews.ts";
import { createNewsCore, type NewsCore } from "../../net/yorenews/internal/core.ts";
import { fetchRssFeed, type FeedReply } from "../../net/yorenews/internal/fetch-feed.ts";
import { readerFor } from "../../net/yorenews/internal/reader.ts";
import { testNewsDeps, testNewsRoom, testPerson } from "../../net/yorenews/internal/testing.ts";

/** Where a relative feed resolves in a test (the Development Blog is `blog/feed.xml`). */
export const TEST_SITE_ROOT = "https://yore.test/";

/** How long a backfill waits for its answer in a test: a test desktop
 *  answers at once, so this only ends a wait for someone who left. */
const TEST_WAIT_MS = 20;

/** Another desktop on the test's YoreNews. */
export interface TestNewsPeer {
  /** Their screen name. */
  readonly name: string;
  /** Their key: the id of their feed. */
  readonly pubkey: string;
  /** Whether they are still in the room. */
  readonly joined: boolean;
  /** Publishes a post to their feed; resolves to its id. */
  publish(title: string, body: string): Promise<string>;
  /** The posts this desktop has from others (newest first), once the room is quiet. */
  received(): Promise<readonly NewsHeadline[]>;
  /** Leaves the room. */
  leave(): void;
}

/** One fake YoreNews: the program's reader, and the desktops a test brings in. */
export interface TestNews {
  readonly binding: ServiceBinding<typeof YoreNews>;
  /** The program desktop's key (its posts are signed with it). */
  me(): string;
  /** Another desktop called `name` joins the room. */
  peer(name: string): Promise<TestNewsPeer>;
  /** Resolves once nothing is on its way in the room and no desktop is
   *  busy (a post being checked, a backfill, a feed loading). */
  settle(): Promise<void>;
  /** Settles when something is under way: true when something was (the
   *  test runner's network drain, beside the room hubs'). */
  drain(): Promise<boolean>;
  /** Stops every desktop and empties the room and storage (between tests). */
  reset(): void;
}

export interface TestNewsOptions {
  /** The program user's screen name. */
  readonly screenName: string;
  /** The test's clock (ms). */
  readonly now: () => number;
  /** What an address answers (the test's HTTP stubs); a throw is a failed load. */
  readonly http?: (url: string) => { readonly status: number; readonly body: string };
}

/** How many turns `settle` waits for the room to go quiet before it gives up. */
const SETTLE_TURNS = 500;

const turn = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, Math.min(ms, TEST_WAIT_MS));
  });

export function createTestNews(options: TestNewsOptions): TestNews {
  let room = testNewsRoom();
  let me = testPerson();
  let program: NewsCore | null = null;
  let peers: NewsCore[] = [];

  const load = (url: string): Promise<FeedReply> => {
    const http = options.http;
    if (!http) return Promise.reject(new Error(`no feed at ${url} in this test`));
    try {
      const reply = http(url);
      return Promise.resolve({
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        text: () => Promise.resolve(reply.body),
      });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const programCore = (): NewsCore => {
    if (program) return program;
    program = createNewsCore({
      ...testNewsDeps({
        person: me,
        screenName: options.screenName,
        // A desktop joins once its core has wired the room, as on YoreNet.
        join: () => Promise.resolve(room.member("me")),
        feeds: (url) => fetchRssFeed(url, { load, root: TEST_SITE_ROOT }),
        now: options.now,
      }),
      wait,
    });
    return program;
  };

  const binding = stub(YoreNews, {
    open: async (_a, c) => {
      const core = programCore();
      await core.start();
      // The core lives until the test ends, as the desktop's storage does.
      return wrapNewsReader.wrap(readerFor(core, () => {}, c.signal));
    },
  });

  const busy = () => room.pending() || !!program?.busy() || peers.some((p) => p.busy());
  const settle = async () => {
    for (let i = 0; i < SETTLE_TURNS; i++) {
      if (!busy()) return;
      await turn();
    }
    throw new Error("YoreNews did not settle: its desktops are still busy");
  };

  return {
    binding,
    me: () => me.pubkey,
    settle,
    async drain() {
      if (!busy()) return false;
      await settle();
      return true;
    },
    async peer(name) {
      const person = testPerson();
      const core = createNewsCore({
        ...testNewsDeps({
          person,
          screenName: name,
          join: () => Promise.resolve(room.member(name)),
          now: options.now,
        }),
        wait,
      });
      peers.push(core);
      await core.start();
      let joined = true;
      return {
        name,
        pubkey: person.pubkey,
        get joined() {
          return joined;
        },
        publish: (title, body) => core.publish(title, body),
        received: async () => {
          await settle();
          return core.headlines("public", "").filter((h) => !h.mine);
        },
        leave() {
          joined = false;
          core.stop();
        },
      };
    },
    reset() {
      program?.stop();
      program = null;
      for (const peer of peers) peer.stop();
      peers = [];
      room = testNewsRoom();
      me = testPerson();
    },
  };
}
