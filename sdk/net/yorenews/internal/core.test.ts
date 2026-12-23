import { describe, expect, test } from "bun:test";
import { createNewsCore, BLOG_FEED_URL } from "./core.ts";
import { testNewsDeps, testNewsRoom, testPerson } from "./testing.ts";
import { memoryStorage } from "./store.ts";
import { verifyEvent } from "./protocol.ts";
import type { RssFeed } from "../../../lib/rss.ts";

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const BLOG: RssFeed = {
  title: "Development Blog",
  items: [
    {
      id: "rss:blog/feed.xml#one",
      author: BLOG_FEED_URL,
      ts: Date.parse("2026-08-01T00:00:00Z"),
      title: "One",
      body: "# One\n\nHello **world**",
      format: "md",
      baseUrl: "https://example.test/blog/one.md",
    },
    {
      id: "rss:blog/feed.xml#two",
      author: BLOG_FEED_URL,
      ts: Date.parse("2026-08-02T00:00:00Z"),
      title: "Two",
      body: "<p>Two <script>alert(1)</script></p>",
      format: "html",
      link: "https://example.test/two",
    },
  ],
};

describe("a reader on its own", () => {
  test("follows the Development Blog once, and reads it", async () => {
    const storage = memoryStorage();
    const core = createNewsCore(testNewsDeps({ storage, feeds: () => Promise.resolve(BLOG) }));
    await core.start();
    await settle();
    const summary = core.summary();
    expect(summary.feeds.map((f) => [f.id, f.title, f.unread])).toEqual([
      [BLOG_FEED_URL, "Development Blog", 2],
    ]);
    expect(core.headlines("all", "").map((h) => h.title)).toEqual(["Two", "One"]);
    expect(core.headlines(BLOG_FEED_URL, "world").map((h) => h.title)).toEqual(["One"]);
    expect(core.headlines("all", "")[0]?.byline).toBe("Development Blog · 2026-08-02");
    const one = core.article("rss:blog/feed.xml#one");
    expect(one?.document.blocks.length).toBeGreaterThan(0);
    expect(one?.html).toBe("");
    const two = core.article("rss:blog/feed.xml#two");
    expect(two?.document.blocks).toEqual([]);
    expect(two?.html).toContain("<p>Two");
    expect(core.postLink("rss:blog/feed.xml#two")).toBe("https://example.test/two");
    core.stop();

    // Unfollowed, it stays unfollowed after a restart.
    const again = createNewsCore(testNewsDeps({ storage, feeds: () => Promise.resolve(BLOG) }));
    await again.start();
    await again.unfollow(BLOG_FEED_URL);
    again.stop();
    const third = createNewsCore(testNewsDeps({ storage, feeds: () => Promise.resolve(BLOG) }));
    await third.start();
    expect(third.summary().feeds).toEqual([]);
    third.stop();
  });

  test("keeps read marks and counts what is unread", async () => {
    const core = createNewsCore(testNewsDeps({ feeds: () => Promise.resolve(BLOG) }));
    const changes: string[] = [];
    core.onChange((c) => changes.push(`${String(c.posts)}/${String(c.read)}/${String(c.feeds)}`));
    await core.start();
    await settle();
    expect(core.unreadIn("all")).toEqual(["rss:blog/feed.xml#two", "rss:blog/feed.xml#one"]);
    changes.length = 0;
    await core.markRead("rss:blog/feed.xml#two", true);
    await settle();
    expect(changes).toEqual(["false/true/false"]);
    expect(core.unreadIn("all")).toEqual(["rss:blog/feed.xml#one"]);
    expect(core.summary().allUnread).toBe(1);
    await core.markFeedRead(BLOG_FEED_URL);
    expect(core.summary().totalUnread).toBe(0);
    await core.markRead("rss:blog/feed.xml#one", false);
    expect(core.unreadIn(BLOG_FEED_URL)).toEqual(["rss:blog/feed.xml#one"]);
    core.stop();
  });

  test("says why a target cannot be followed", async () => {
    const me = testPerson();
    const core = createNewsCore(testNewsDeps({ person: me }));
    await core.start();
    expect(core.followProblem("nonsense")).toBe(
      "That doesn't look like a feed pubkey, follow link, or RSS URL.",
    );
    expect(core.followProblem(me.pubkey)).toBe("That's your own feed.");
    expect(core.followProblem("https://example.test/feed.xml")).toBeNull();
    expect(core.followProblem(`beacon:follow?k=${"a".repeat(64)}`)).toBeNull();
    expect(core.feedLink()).toContain(encodeURIComponent(`beacon:follow?k=${me.pubkey}`));
    core.stop();
  });

  test("publishes, previews and deletes the user's own posts", async () => {
    const me = testPerson();
    const core = createNewsCore(testNewsDeps({ person: me, screenName: "Ada" }));
    await core.start();
    const id = await core.publish("Hello", "My **first** post.");
    expect(core.headlines("mine", "")).toEqual([
      { id, title: "Hello", byline: "Ada · 0s", mine: true },
    ]);
    expect(core.article(id)?.document.blocks.length).toBeGreaterThan(0);
    expect(core.preview("", "<b>bold</b>").html).toContain("<b>bold</b>");
    expect(core.preview("Draft", "plain").title).toBe("Draft");
    await core.deletePost(id);
    expect(core.headlines("mine", "")).toEqual([]);
    core.stop();
  });
  test("loads the user's own posts on start, however many newer posts the cache holds", async () => {
    // A desktop clock set in the past made a new post older than the 500
    // newest cached ones, and it vanished from My Feed on the next launch.
    const me = testPerson();
    const storage = memoryStorage();
    const first = createNewsCore(testNewsDeps({ person: me, storage, now: () => 1_000 }));
    await first.start();
    const id = await first.publish("Old clock", "Posted in 1970.");
    first.stop();
    await storage.putSeen(
      Array.from({ length: 600 }, (_, i) => ({
        id: `rss:x#${String(i)}`,
        author: BLOG_FEED_URL,
        ts: 2_000 + i,
        title: String(i),
      })),
    );
    const again = createNewsCore(testNewsDeps({ person: me, storage }));
    await again.start();
    expect(again.headlines("mine", "").map((h) => h.id)).toEqual([id]);
    again.stop();
  });
});

describe("two desktops in one room", () => {
  test("a follower gets new posts live, and older ones by backfill", async () => {
    let clock = 1_700_000_000_000;
    const now = () => (clock += 1000);
    const room = testNewsRoom();
    const ada = testPerson();
    const grace = testPerson();
    const adaCore = createNewsCore(
      testNewsDeps({
        person: ada,
        screenName: "Ada",
        now,
        join: () => Promise.resolve(room.member("ada")),
      }),
    );
    await adaCore.start();
    await settle();
    const before = await adaCore.publish("Before", "Posted while Grace was away.");

    const graceCore = createNewsCore(
      testNewsDeps({
        person: grace,
        screenName: "Grace",
        now,
        join: () => Promise.resolve(room.member("grace")),
      }),
    );
    await graceCore.start();
    await settle();
    // Grace hears Ada's hello: Ada is someone to discover.
    expect(graceCore.summary().discover).toEqual([
      { pubkey: ada.pubkey, name: "Ada", online: true },
    ]);
    expect(await graceCore.follow(ada.pubkey)).toBe(ada.pubkey);
    await settle();
    expect(graceCore.headlines(ada.pubkey, "").map((h) => h.id)).toEqual([before]);

    const live = await adaCore.publish("Live", "Hello, Grace.");
    await settle();
    expect(graceCore.headlines("all", "").map((h) => h.id)).toEqual([live, before]);
    expect(graceCore.summary().feeds.find((f) => f.id === ada.pubkey)).toEqual({
      id: ada.pubkey,
      kind: "peer",
      title: "Ada",
      unread: 2,
    });
    expect(graceCore.article(live)?.followable).toBe(false);
    adaCore.stop();
    graceCore.stop();
  });

  test("a post signed by native Beacon is read, and a forged one is not", async () => {
    const room = testNewsRoom();
    const reader = createNewsCore(testNewsDeps({ join: () => Promise.resolve(room.member("me")) }));
    await reader.start();
    await settle();
    const native = room.member("native");
    const author = testPerson();
    const post = await author.post("From native", "Signed without a program prefix.", 1);
    expect(await verifyEvent(post)).toBe(true);
    native.send("hello", { pubkey: author.pubkey, screenName: "Hedy" });
    native.send("evt", { ...post, title: "Forged" });
    native.send("evt", { ...post });
    await settle();
    expect(reader.headlines("public", "").map((h) => h.title)).toEqual(["From native"]);
    expect(reader.article(post.id)?.followable).toBe(true);
    expect(reader.postLink(post.id)).toContain(
      encodeURIComponent(`beacon:post?k=${author.pubkey}`),
    );
    reader.stop();
  });

  test("a person's name and posts come from the computer that proves to be theirs", async () => {
    const room = testNewsRoom();
    const reader = createNewsCore(testNewsDeps({ join: () => Promise.resolve(room.member("me")) }));
    await reader.start();
    await settle();
    const ada = testPerson();
    await reader.follow(ada.pubkey);
    const asked: string[] = [];
    const enter = (name: string, honest: boolean) => {
      const member = room.member(name, honest);
      member.onMessage("freq", (data) => {
        asked.push(`${name} ${(data as { reqId: string }).reqId}`);
      });
      member.send("hello", { pubkey: ada.pubkey, screenName: name });
      return member;
    };
    const other = enter("Other", false);
    await settle();
    expect(asked).toEqual([]);
    expect(reader.summary().online).toBe(0);
    expect(reader.summary().feeds.at(-1)?.title).toBe(ada.pubkey.slice(0, 8));
    const own = enter("Ada", true);
    await settle();
    expect(asked).toEqual(["Ada req1"]);
    expect(reader.summary().online).toBe(1);
    expect(reader.summary().feeds.at(-1)?.title).toBe("Ada");
    // The answer is the one of the computer that was asked.
    const post = { ...(await ada.post("Mine", "Hello.", 1)) };
    other.send("fresp", { reqId: "req1", events: [post] });
    await settle();
    expect(reader.headlines(ada.pubkey, "")).toEqual([]);
    own.send("fresp", { reqId: "req1", events: [post] });
    await settle();
    expect(reader.headlines(ada.pubkey, "").map((h) => h.title)).toEqual(["Mine"]);
    own.leave();
    await settle();
    expect(reader.summary().online).toBe(0);
    reader.stop();
  });

  test("a beacon: link follows its author and finds the post", async () => {
    const room = testNewsRoom();
    const ada = testPerson();
    const adaCore = createNewsCore(
      testNewsDeps({ person: ada, join: () => Promise.resolve(room.member("ada")) }),
    );
    await adaCore.start();
    const id = await adaCore.publish("Linked", "Open me.");
    const reader = createNewsCore(testNewsDeps({ join: () => Promise.resolve(room.member("me")) }));
    await reader.start();
    await settle();
    const link = `beacon:post?k=${ada.pubkey}&id=${id}`;
    expect(reader.linkFollows(link)).toBe(ada.pubkey);
    expect(reader.isFollowing(ada.pubkey)).toBe(false);
    expect(await reader.openLink(link)).toEqual({
      post: id,
      feed: null,
    });
    expect(reader.isFollowing(ada.pubkey)).toBe(true);
    expect(reader.linkFollows(link)).toBeNull();
    expect(reader.linkFollows(`beacon:follow?k=${ada.pubkey}`)).toBeNull();
    expect(reader.linkFollows(reader.feedLink())).toBeNull();
    expect(await reader.openLink("beacon:nothing")).toEqual({ post: null, feed: null });
    adaCore.stop();
    reader.stop();
  });
});
