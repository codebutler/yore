import { test, expect } from "bun:test";
import { notificationsFor, unreadCount } from "./notifications.js";

const ME = "a".repeat(64);
const OTHER = "b".repeat(64);

const myPost = { id: "p1", kind: "post", author: ME, ts: 100, text: "hi" };
const theirReply = { id: "r1", kind: "post", author: OTHER, ts: 110, text: "yo", replyTo: "p1" };
const theirLike = { id: "l1", kind: "like", author: OTHER, ts: 120, target: "p1" };
const theirRepost = { id: "x1", kind: "repost", author: OTHER, ts: 130, target: "p1" };
const mention = { id: "m1", kind: "post", author: OTHER, ts: 140, text: "hey @alice nice" };
const myOwnLike = { id: "l2", kind: "like", author: ME, ts: 150, target: "p1" }; // not a notif
const unrelated = { id: "u1", kind: "post", author: OTHER, ts: 160, text: "weather" };

const ALL = [myPost, theirReply, theirLike, theirRepost, mention, myOwnLike, unrelated];

test("derives replies/likes/reposts targeting my posts + @mentions of me, newest first", () => {
  const notifs = notificationsFor(ALL, ME, "Alice");
  const kinds = notifs.map((n) => n.kind);
  expect(kinds).toEqual(["mention", "repost", "like", "reply"]); // ts desc: 140,130,120,110
  // my own like is excluded
  expect(notifs.some((n) => n.event.id === "l2")).toBe(false);
  // unrelated post is excluded
  expect(notifs.some((n) => n.event.id === "u1")).toBe(false);
});

test("unreadCount counts notifications strictly newer than the watermark", () => {
  const notifs = notificationsFor(ALL, ME, "Alice");
  expect(unreadCount(notifs, 0)).toBe(4);
  expect(unreadCount(notifs, 120)).toBe(2); // ts 130, 140
  expect(unreadCount(notifs, 200)).toBe(0);
});
