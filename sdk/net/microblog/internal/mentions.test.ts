import { test, expect } from "bun:test";
import type { BlogEvent } from "./events.ts";
import { mentionsOf } from "./mentions.ts";

const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

const myPost: BlogEvent = { id: "p1", kind: "post", author: ME, ts: 100, text: "hi" };
const theirReply: BlogEvent = {
  id: "r1",
  kind: "post",
  author: OTHER,
  ts: 110,
  text: "yo",
  replyTo: "p1",
};
const theirLike: BlogEvent = { id: "l1", kind: "like", author: OTHER, ts: 120, target: "p1" };
const theirRepost: BlogEvent = { id: "x1", kind: "repost", author: OTHER, ts: 130, target: "p1" };
const mention: BlogEvent = {
  id: "m1",
  kind: "post",
  author: OTHER,
  ts: 140,
  text: "hey @alice nice",
};
const myOwnLike: BlogEvent = { id: "l2", kind: "like", author: ME, ts: 150, target: "p1" }; // not a notif
const unrelated: BlogEvent = { id: "u1", kind: "post", author: OTHER, ts: 160, text: "weather" };

const ALL = [myPost, theirReply, theirLike, theirRepost, mention, myOwnLike, unrelated];

test("derives replies/likes/reposts targeting my posts + @mentions of me, newest first", () => {
  const notifs = mentionsOf(ALL, { pubkey: ME, name: "Alice" });
  const kinds = notifs.map((n) => n.kind);
  expect(kinds).toEqual(["mention", "repost", "like", "reply"]); // ts desc: 140,130,120,110
  // my own like is excluded
  expect(notifs.some((n) => n.event.id === "l2")).toBe(false);
  // unrelated post is excluded
  expect(notifs.some((n) => n.event.id === "u1")).toBe(false);
});

test("a note that tags me names me; a reply in a thread I am in does not", () => {
  const tagged: BlogEvent = {
    id: "t1",
    kind: "post",
    author: OTHER,
    ts: 170,
    text: "look",
    tags: [["p", ME]],
  };
  const inThread: BlogEvent = { ...tagged, id: "t2", replyTo: "someone-elses" };
  const found = mentionsOf([tagged, inThread], { pubkey: ME, name: "" });
  expect(found.map((n) => n.id)).toEqual(["t1"]);
});
