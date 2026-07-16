import { test, expect } from "bun:test";
import { likesFor, repostsFor, repliesTo, likedBy, topLevelPosts } from "./interactions.ts";

const ev = (o: { id: string; author: string; ts: number; text: string; replyTo?: string }) => ({
  kind: "post",
  ...o,
});
const FIX = [
  ev({ id: "p1", author: "a", ts: 1, text: "root" }),
  ev({ id: "r1", author: "b", ts: 2, text: "reply", replyTo: "p1" }),
  ev({ id: "r2", author: "c", ts: 3, text: "reply2", replyTo: "p1" }),
  { kind: "like", id: "l1", author: "b", ts: 4, target: "p1" },
  { kind: "like", id: "l2", author: "b", ts: 5, target: "p1" }, // dup author
  { kind: "like", id: "l3", author: "c", ts: 6, target: "p1" },
  { kind: "repost", id: "rp1", author: "d", ts: 7, target: "p1", comment: "yes" },
];

test("likesFor dedupes per author", () => {
  expect(likesFor(FIX, "p1").sort()).toEqual(["b", "c"]);
});
test("likedBy", () => {
  expect(likedBy(FIX, "p1", "b")).toBe(true);
  expect(likedBy(FIX, "p1", "z")).toBe(false);
});
test("repliesTo oldest-first", () => {
  expect(repliesTo(FIX, "p1").map((e) => e.id)).toEqual(["r1", "r2"]);
});
test("repostsFor", () => {
  expect(repostsFor(FIX, "p1").map((e) => e.id)).toEqual(["rp1"]);
});
test("topLevelPosts excludes replies, newest-first", () => {
  expect(topLevelPosts(FIX).map((e) => e.id)).toEqual(["p1"]);
});
