import { afterEach, expect, test } from "bun:test";
import { createTestNostrNetwork, type TestNostrAccount } from "../../../wren/runtime/test-nostr.ts";
import { testRelays } from "../../../wren/runtime/test-microblog.ts";
import type { MicroblogChange } from "../../microblog.ts";
import { createBlogCore, type BlogCore, type BlogDeps, type BlogRelays } from "./core.ts";
import {
  NIP,
  buildDelete,
  buildMetadata,
  buildReaction,
  buildRepost,
  buildTextNote,
} from "./events.ts";
import { readerFor } from "./reader.ts";
import type { BlogStorage } from "./store.ts";
import { memoryStorage, testBlogDeps } from "./testing.ts";

const ME = "aa".repeat(32);
const GRACE = "bb".repeat(32);
const EVE = "cc".repeat(32);
const NOW = 1_700_000_000_000;

const cores: BlogCore[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.stop();
});

interface Desktop {
  readonly core: BlogCore;
  readonly storage: BlogStorage;
  readonly mine: TestNostrAccount;
  readonly warnings: string[];
  as(pubkey: string): TestNostrAccount;
  quiet(): Promise<void>;
}

async function desktop(
  over: Partial<BlogDeps> = {},
  before: (as: (pubkey: string) => TestNostrAccount) => void = () => {},
  wrap: (relays: BlogRelays) => BlogRelays = (relays) => relays,
): Promise<Desktop> {
  const network = createTestNostrNetwork(ME);
  const as = (pubkey: string) => network.as(pubkey, () => NOW);
  before(as);
  const storage = over.storage ?? memoryStorage();
  const warnings: string[] = [];
  const core = createBlogCore({
    ...testBlogDeps({
      pubkey: ME,
      screenName: "Ada",
      relays: wrap(testRelays(as(ME))),
      now: () => NOW,
      storage,
      prepare: () =>
        Promise.resolve({
          hash: "h1",
          mime: "image/png",
          bytes: new Uint8Array([1, 2]),
          w: 4,
          h: 3,
        }),
      warn: (message) => warnings.push(message),
    }),
    ...over,
  });
  cores.push(core);
  const quiet = async () => {
    for (let i = 0; i < 200; i++) {
      if (!core.busy()) return;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("the core did not settle");
  };
  await core.start();
  await quiet();
  return { core, storage, mine: as(ME), warnings, as, quiet };
}

const named = (name: string) =>
  buildMetadata({ name, bio: "", picture: "", nip05: "", website: "" });
const texts = (core: BlogCore, ...args: Parameters<BlogCore["feed"]>) =>
  core.feed(...args).map((p) => p.note?.text);
const people = (account: TestNostrAccount, kind: number) =>
  account.query([{ kinds: [kind], authors: [ME] }]).at(-1)?.tags;

test("a stranger's note is in the network and one followed is home, under their name", async () => {
  const d = await desktop();
  d.as(GRACE).publish(named("Grace"));
  d.as(GRACE).publish(buildTextNote({ text: "first" }));
  d.as(GRACE).publish(buildTextNote({ text: "second" }));
  await d.quiet();
  expect(texts(d.core, "network", "")).toEqual(["second", "first"]);
  expect(d.core.feed("network", "")[0]?.note?.author.name).toBe("Grace");
  expect(d.core.feed("home", "")).toEqual([]);
  await d.core.setFollowing(GRACE, true);
  expect(texts(d.core, "home", "")).toEqual(["second", "first"]);
});

test("following somebody keeps who the user followed elsewhere, petnames and all", async () => {
  const other = ["p", EVE, "wss://relay.test", "evie"];
  const d = await desktop({}, (as) => {
    as(ME).publish({ kind: NIP.CONTACTS, content: "relays", tags: [other] });
  });
  expect(d.core.profile(EVE).following).toBe(true);
  await d.core.setFollowing(GRACE, true);
  expect(people(d.mine, NIP.CONTACTS)).toEqual([other, ["p", GRACE]]);
  expect(d.mine.query([{ kinds: [NIP.CONTACTS] }]).at(-1)?.content).toBe("relays");
  await d.core.setFollowing(EVE, false);
  expect(people(d.mine, NIP.CONTACTS)).toEqual([["p", GRACE]]);
});

test("a list this desktop has not heard yet is taken in before it is changed", async () => {
  // The relays answer questions but have not streamed the list.
  const d = await desktop(
    {},
    (as) => {
      as(ME).publish({
        kind: NIP.MUTE_LIST,
        content: "sealed",
        tags: [
          ["p", EVE],
          ["word", "spam"],
        ],
      });
    },
    (relays) => ({ ...relays, subscribe: () => Promise.resolve({ cancel: () => {} }) }),
  );
  expect(d.core.profile(EVE).muted).toBe(false);
  await d.core.setMuted(GRACE, true);
  expect(people(d.mine, NIP.MUTE_LIST)).toEqual([
    ["p", EVE],
    ["word", "spam"],
    ["p", GRACE],
  ]);
  expect(d.mine.query([{ kinds: [NIP.MUTE_LIST] }]).at(-1)?.content).toBe("sealed");
  expect(d.core.profile(EVE).muted).toBe(true);
});

test("with no answer from the relays, a list they have is not replaced", async () => {
  const list = ["p", GRACE];
  const d = await desktop(
    {},
    (as) => {
      as(ME).publish({ kind: NIP.CONTACTS, tags: [list] });
    },
    (relays) => ({
      ...relays,
      subscribe: () => Promise.resolve({ cancel: () => {} }),
      query: (filters, mustAnswer) =>
        mustAnswer ? Promise.reject(new Error("no answer")) : relays.query(filters),
    }),
  );
  let refused = "";
  await d.core.setFollowing(EVE, true).catch((error: unknown) => {
    refused = String(error);
  });
  expect(refused).toContain("no answer");
  expect(people(d.mine, NIP.CONTACTS)).toEqual([list]);
  expect(d.core.profile(EVE).following).toBe(false);
});

test("relays that never had the list get the one kept here", async () => {
  const storage = memoryStorage();
  const first = await desktop({ storage });
  await first.core.setFollowing(GRACE, true);
  await first.quiet();
  const moved = await desktop({ storage });
  await moved.core.setFollowing(EVE, true);
  expect(people(moved.mine, NIP.CONTACTS)).toEqual([
    ["p", GRACE],
    ["p", EVE],
  ]);
});

test("a list that could not be read here is taken from the relays again", async () => {
  const storage = memoryStorage();
  await storage.setMeta("contactsAt", NOW + 5000);
  const d = await desktop({ storage }, (as) => {
    as(ME).publish({ kind: NIP.CONTACTS, tags: [["p", EVE]] });
  });
  await d.core.setFollowing(GRACE, true);
  expect(people(d.mine, NIP.CONTACTS)).toEqual([
    ["p", EVE],
    ["p", GRACE],
  ]);
});

test("a note dated far ahead is not taken, so it hides nothing", async () => {
  const d = await desktop();
  const ahead = Math.floor(NOW / 1000) + 10 * 365 * 86_400;
  d.as(EVE).publish({ ...buildTextNote({ text: "@ada 2033", mentions: [ME] }), createdAt: ahead });
  await d.quiet();
  expect(d.core.mentions()).toEqual([]);
  d.as(GRACE).publish(buildTextNote({ text: "@ada hi", mentions: [ME] }));
  await d.quiet();
  await d.core.markMentionsRead();
  d.as(GRACE).publish(buildTextNote({ text: "@ada again", mentions: [ME] }));
  await d.quiet();
  expect(d.core.unread()).toBe(1);
});

test("a blocked person is nowhere: reposts, messages, what was kept", async () => {
  const d = await desktop();
  // A repost is heard from somebody followed.
  await d.core.setFollowing(GRACE, true);
  const note = d.as(EVE).publish(buildTextNote({ text: "bad" }));
  d.as(GRACE).publish(buildRepost(note.id, EVE, ""));
  d.as(EVE).sendMessage(ME, "psst");
  await d.quiet();
  expect(d.core.feed("network", "")).toHaveLength(2);
  await d.core.setMuted(EVE, true);
  expect(d.core.feed("network", "")).toEqual([]);
  await d.core.setBlocked(EVE, true);
  expect(d.core.note(note.id)).toBeNull();
  expect(await d.core.messages("")).toEqual([]);
  expect((await d.storage.seen(10)).map((e) => e.author)).toEqual([GRACE]);
});

test("a change is dated after the list it replaces, within one second too", async () => {
  const d = await desktop();
  await d.core.setFollowing(GRACE, true);
  await d.core.setFollowing(EVE, true);
  const dates = d.mine.query([{ kinds: [NIP.CONTACTS] }]).map((n) => n.createdAt);
  expect(dates).toHaveLength(2);
  expect(dates[1]).toBeGreaterThan(dates[0] ?? Infinity);
});

test("likes, replies and reposts count, and are mentions until read", async () => {
  const d = await desktop();
  const id = await d.core.post("hello", null);
  const grace = d.as(GRACE);
  grace.publish(buildTextNote({ text: "hi!", replyTo: id, mentions: [ME] }));
  grace.publish(buildReaction(id, ME));
  grace.publish(buildReaction(id, ME));
  grace.publish(buildRepost(id, ME, "this"));
  await d.quiet();
  expect(d.core.counts([id])).toEqual([
    { id, replies: 1, reposts: 1, likes: 1, liked: false, bookmarked: false },
  ]);
  expect(new Set(d.core.mentions().map((m) => m.kind))).toEqual(
    new Set(["repost", "like", "reply"]),
  );
  expect(d.core.unread()).toBe(d.core.mentions().length);
  await d.core.markMentionsRead();
  expect(d.core.unread()).toBe(0);
  await d.core.react(id, "+");
  await d.core.react(id, "+");
  expect(d.core.counts([id])[0]).toMatchObject({ likes: 2, liked: true });
});

test("a reply names the thread and reaches everybody in it", async () => {
  const d = await desktop();
  const root = d.as(GRACE).publish(buildTextNote({ text: "root" }));
  const middle = d
    .as(EVE)
    .publish(buildTextNote({ text: "middle", replyTo: root.id, mentions: [GRACE] }));
  await d.quiet();
  const id = await d.core.reply(middle.id, "last");
  expect(d.mine.query([{ ids: [id] }])[0]?.tags).toEqual([
    ["e", root.id, "", "root"],
    ["e", middle.id, "", "reply"],
    ["p", EVE],
    ["p", GRACE],
  ]);
  expect(texts(d.core, "replies", middle.id)).toEqual(["last"]);
});

test("a deleted note goes, for its author only, and a late copy stays away", async () => {
  const d = await desktop();
  const grace = d.as(GRACE);
  const note = grace.publish(buildTextNote({ text: "oops" }));
  await d.quiet();
  d.as(EVE).publish(buildDelete([note.id]));
  await d.quiet();
  expect(d.core.note(note.id)?.text).toBe("oops");
  await d.core.setFollowing(GRACE, true);
  await d.quiet();
  grace.publish(buildDelete([note.id]));
  await d.quiet();
  expect(d.core.note(note.id)).toBeNull();
  await d.core.load("author", GRACE);
  expect(d.core.note(note.id)).toBeNull();
  expect(await d.storage.seen(10)).toEqual([]);
});

test("muted people leave the feeds but their own; blocked people leave them all", async () => {
  const d = await desktop();
  d.as(GRACE).publish(buildTextNote({ text: "hey" }));
  await d.quiet();
  await d.core.setMuted(GRACE, true);
  expect(texts(d.core, "network", "")).toEqual([]);
  expect(texts(d.core, "author", GRACE)).toEqual(["hey"]);
  await d.core.setBlocked(GRACE, true);
  expect(texts(d.core, "author", GRACE)).toEqual([]);
});

test("what a program looked for shows there, not in the network", async () => {
  const d = await desktop({}, (as) => {
    as(EVE).publish(buildTextNote({ text: "old #Tea talk" }));
    for (let i = 0; i < 45; i++) as(GRACE).publish(buildTextNote({ text: `n${String(i)}` }));
  });
  expect(texts(d.core, "network", "")).not.toContain("old #Tea talk");
  await d.core.load("tag", "tea");
  expect(texts(d.core, "tag", "tea")).toEqual(["old #Tea talk"]);
  expect(texts(d.core, "network", "")).not.toContain("old #Tea talk");
});

test("the next start shows what came before, offline", async () => {
  const storage = memoryStorage();
  const first = await desktop({ storage });
  first.as(GRACE).publish(named("Grace"));
  first.as(GRACE).publish(buildTextNote({ text: "kept" }));
  await first.core.post("mine", null);
  await first.quiet();
  const fail = () => Promise.reject(new Error("offline"));
  const second = await desktop({ storage }, undefined, (relays) => ({
    ...relays,
    subscribe: fail,
    query: fail,
  }));
  expect(new Set(texts(second.core, "network", ""))).toEqual(new Set(["kept", "mine"]));
  expect(second.core.profile(GRACE).name).toBe("Grace");
  expect(second.warnings).toContain("[microblog] reaching the relays failed");
});

test("times are on the desktop's clock, whatever the real one says", async () => {
  const desktopNow = Date.UTC(2003, 8, 23);
  const d = await desktop({ now: () => desktopNow });
  const id = await d.core.post("now", null);
  expect(Math.abs((d.core.note(id)?.at ?? 0) - desktopNow)).toBeLessThan(2000);
});

test("an attachment is uploaded when it is posted, with its size", async () => {
  const d = await desktop();
  const media = await d.core.attach("/Home/cat.png");
  expect(media).toMatchObject({ kind: "image", width: 4, height: 3, url: "" });
  const id = await d.core.post("look", media);
  expect(d.core.note(id)?.media?.url).toBe("https://media.test/2");
});

test("lists are kept, and are feeds", async () => {
  const d = await desktop();
  d.as(GRACE).publish(buildTextNote({ text: "listed" }));
  await d.quiet();
  const id = await d.core.createList("  Friends ");
  await d.core.setListed(id, GRACE, true);
  await d.core.renameList(id, "Pals");
  expect(d.core.lists()).toMatchObject([{ id, name: "Pals", members: [{ pubkey: GRACE }] }]);
  expect(texts(d.core, "list", id)).toEqual(["listed"]);
  const next = await d.core.createList("");
  await d.core.deleteList(id);
  expect(d.core.lists().map((l) => l.id)).toEqual([next]);
  expect(await d.core.createList("Again")).not.toBe(next);
});

test("links name notes, people and messages", async () => {
  const d = await desktop();
  const note = d.as(GRACE).publish(buildTextNote({ text: "linked" }));
  expect(await d.core.openLink(`chirp:note?id=${note.id}`)).toEqual({ kind: "note", id: note.id });
  expect(await d.core.openLink(`chirp:user?pk=${GRACE}`)).toEqual({ kind: "profile", id: GRACE });
  expect(await d.core.openLink(`chirp:dm?pk=${GRACE}`)).toEqual({ kind: "messages", id: GRACE });
  expect(await d.core.openLink(`nostr:${GRACE}`)).toEqual({ kind: "profile", id: GRACE });
  expect(await d.core.openLink(`chirp:note?id=${"0".repeat(64)}`)).toEqual({
    kind: "none",
    id: "",
  });
});

test("a program is told of private messages only once it has read them", async () => {
  const d = await desktop();
  const heard: MicroblogChange[] = [];
  const reader = readerFor({ core: d.core, release: () => {} });
  reader.onChange((change) => heard.push(change));
  d.as(GRACE).sendMessage(ME, "psst");
  await d.quiet();
  expect(heard).toEqual([]);
  expect((await reader.messages()).map((m) => m.text)).toEqual(["psst"]);
  d.as(GRACE).sendMessage(ME, "again");
  await d.quiet();
  expect(heard.map((c) => c.messages)).toEqual([true]);
  reader.close();
});
