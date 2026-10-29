import { describe, expect, test } from "bun:test";
import {
  audienceAllows,
  busyBlocks,
  checkHello,
  checkReply,
  checkRequest,
  correspondents,
  freeSlots,
  helloBytes,
  laneRects,
  nextCommonFree,
  parseHello,
  parseReply,
  parseRequest,
  replyBytes,
  requestBytes,
  type Request,
  type Reply,
  type RequestContext,
} from "./free-busy-protocol.ts";
const alice = "a".repeat(64),
  bob = "b".repeat(64),
  sig = "c".repeat(128);
const verify = async (_key: string, bytes: Uint8Array, signature: string) =>
  signature === sig && bytes.length > 0;
const request = (patch: Partial<Request> = {}): Request => ({
  v: 1,
  type: "req",
  id: "1234567890abcdef",
  from: alice,
  peerId: "peer-a",
  to: bob,
  start: 1_000_000,
  end: 2_000_000,
  ts: 1_500_000,
  sig,
  ...patch,
});
const context = (patch: Partial<RequestContext> = {}): RequestContext => ({
  me: bob,
  sender: "peer-a",
  now: 1_500_000,
  verify,
  policy: "anyone",
  lists: { correspondents: new Set(), buddies: new Set(), blocked: new Set() },
  seen: new Map(),
  recent: new Map(),
  ...patch,
});
const reply = (patch: Partial<Reply> = {}): Reply => ({
  v: 1,
  type: "reply",
  re: "1234567890abcdef",
  from: bob,
  peerId: "peer-b",
  to: alice,
  start: 1_000_000,
  end: 2_000_000,
  status: "ok",
  busy: [[1_100_000, 1_200_000]],
  ts: 1_500_000,
  sig,
  ...patch,
});
describe("free/busy wire", () => {
  test("parsers reject malformed messages and signatures include every field", () => {
    expect(parseHello({ v: 1, pubkey: alice, peerId: "p", sig })).not.toBeNull();
    expect(parseHello({ v: 1, pubkey: "bad", peerId: "p", sig })).toBeNull();
    expect(parseRequest(request())).not.toBeNull();
    expect(parseRequest(request({ id: "bad" }))).toBeNull();
    expect(parseReply(reply())).not.toBeNull();
    expect(parseReply(reply({ busy: [[5, 2]] }))).toBeNull();
    expect(parseReply(reply({ status: "refused", busy: [[1, 2]] }))).toBeNull();
    expect(new TextDecoder().decode(helloBytes("peer-a"))).toContain("peer-a");
    expect(new TextDecoder().decode(requestBytes(request()))).toContain("peer-a");
    expect(new TextDecoder().decode(replyBytes(reply()))).toContain("peer-b");
  });
  test("hello and request bind to sender peer id, request needs no hello", async () => {
    const hello = parseHello({ v: 1, pubkey: alice, peerId: "peer-a", sig })!;
    expect(await checkHello(hello, "peer-a", verify)).toBe(true);
    expect(await checkHello(hello, "replayer", verify)).toBe(false);
    expect((await checkRequest(request(), context())).action).toBe("answer");
    expect((await checkRequest(request(), context({ sender: "replayer" }))).reason).toBe(
      "peer id mismatch",
    );
  });
  test("wrong recipient, signature, clock, range, replay and rate checks", async () => {
    for (const [r, c, reason] of [
      [request({ to: alice }), context(), "wrong recipient"],
      [request({ sig: "0".repeat(128) }), context(), "bad signature"],
      [request({ ts: 1_000_000 }), context(), "stale request"],
      [request({ end: 1_000_000 }), context(), "invalid range"],
      [request({ end: 1_000_000 + 15 * 86_400_000 }), context(), "invalid range"],
    ] as const)
      expect((await checkRequest(r, c)).reason).toBe(reason);
    const ctx = context();
    expect((await checkRequest(request(), ctx)).action).toBe("answer");
    expect((await checkRequest(request(), ctx)).reason).toBe("replayed request");
    const busyCtx = context({ recent: new Map([[alice, Array(20).fill(1_500_000)]]) });
    expect((await checkRequest(request(), busyCtx)).reason).toBe("rate limit");
  });
  test("replies require asked key, sender, id and matching interval", async () => {
    const pending = {
      id: "1234567890abcdef",
      pubkey: bob,
      peerId: "peer-b",
      me: alice,
      start: 1_000_000,
      end: 2_000_000,
    };
    expect(await checkReply(reply(), pending, "peer-b", verify)).toBe(true);
    expect(await checkReply(reply(), pending, "replayer", verify)).toBe(false);
    expect(await checkReply(reply({ from: alice }), pending, "peer-b", verify)).toBe(false);
    expect(await checkReply(reply({ re: "0".repeat(16) }), pending, "peer-b", verify)).toBe(false);
    expect(await checkReply(reply({ sig: "0".repeat(128) }), pending, "peer-b", verify)).toBe(
      false,
    );
  });
});
describe("availability", () => {
  test("audience admits buddies or correspondents but never blocked buddies", () => {
    const lists = {
      correspondents: new Set([alice]),
      buddies: new Set([bob]),
      blocked: new Set([bob]),
    };
    expect(audienceAllows("nobody", alice, lists)).toBe(false);
    expect(audienceAllows("met", alice, lists)).toBe(true);
    expect(audienceAllows("met", bob, lists)).toBe(false);
    expect(audienceAllows("anyone", bob, lists)).toBe(false);
    expect(audienceAllows("anyone", "other", lists)).toBe(true);
    expect([
      ...correspondents(
        [{ organizer: alice, attendees: [{ pubkey: bob }] }, { organizer: bob }],
        alice,
      ),
    ]).toEqual([bob]);
  });
  test("merges close events, rounds outward, skips all-day, expands recurrence", () => {
    const t = new Date(2026, 9, 29, 0, 0).getTime();
    const m = 60_000;
    const events = [
      {
        id: "one",
        title: "Secret breakfast",
        dtStart: t + 10 * 60 * m + 7 * m,
        dtEnd: t + 11 * 60 * m + 2 * m,
      },
      { id: "two", dtStart: t + 11 * 60 * m + 10 * m, dtEnd: t + 12 * 60 * m + 1 * m },
      { id: "all", dtStart: t, dtEnd: t + 86_400_000, allDay: true },
      {
        id: "weekly",
        dtStart: t + 14 * 60 * m,
        dtEnd: t + 15 * 60 * m,
        recur: { freq: "WEEKLY", interval: 1 },
      },
    ];
    expect(busyBlocks(events, t, t + 86_400_000)).toEqual([
      [t + 10 * 60 * m, t + 12 * 60 * m + 15 * m],
      [t + 14 * 60 * m, t + 15 * 60 * m],
    ]);
    expect(JSON.stringify(busyBlocks(events, t, t + 86_400_000))).not.toContain("Secret breakfast");
    expect(busyBlocks(events, t + 7 * 86_400_000, t + 8 * 86_400_000)).toEqual([
      [t + 7 * 86_400_000 + 14 * 60 * m, t + 7 * 86_400_000 + 15 * 60 * m],
    ]);
  });
  test("free slots, next common time across days, and clipped lane rectangles", () => {
    const day = new Date(2026, 9, 29, 0, 0).getTime();
    const hour = 3_600_000;
    expect(
      freeSlots(
        [[[day + 8 * hour, day + 9 * hour]], [[day + 10 * hour, day + 11 * hour]]],
        day + 8 * hour,
        day + 12 * hour,
        hour,
      ),
    ).toEqual([
      [day + 9 * hour, day + 10 * hour],
      [day + 11 * hour, day + 12 * hour],
    ]);
    expect(nextCommonFree([[[day + 8 * hour, day + 18 * hour]]], day + 8 * hour, hour)).toBe(
      day + 32 * hour,
    );
    expect(
      laneRects(
        [
          [day - hour, day + hour],
          [day + 11 * hour, day + 13 * hour],
        ],
        day,
        day + 12 * hour,
      ),
    ).toEqual([
      [0, 1 / 12],
      [11 / 12, 1],
    ]);
  });
});
