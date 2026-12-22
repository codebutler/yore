import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { sign as identitySign } from "../../../system/identity.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { schnorr } from "../../../../vendor/noble-secp/noble-secp.mjs";
import {
  allAnswered,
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
  normalizeCache,
  cachedAnswerFrom,
  putCache,
  QUARTER_MS,
  type Request,
  type Reply,
  type RequestContext,
} from "./free-busy-protocol.ts";
const alice = "a".repeat(64),
  bob = "b".repeat(64),
  sig = "c".repeat(128);
const verify = (_key: string, bytes: Uint8Array, signature: string) =>
  fixturePromise(() => signature === sig && bytes.length > 0);
const request = (patch: Partial<Request> = {}): Request => ({
  v: 1,
  type: "req",
  id: "1234567890abcdef",
  from: alice,
  peerId: "peer-a",
  to: bob,
  start: 900_000,
  end: 1_800_000,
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
  lists: () =>
    fixturePromise(() => ({ correspondents: new Set(), buddies: new Set(), blocked: new Set() })),
  seen: new Map(),
  recent: new Map(),
  globalRecent: [],
  ...patch,
});
const reply = (patch: Partial<Reply> = {}): Reply => ({
  v: 1,
  type: "reply",
  re: "1234567890abcdef",
  from: bob,
  peerId: "peer-b",
  to: alice,
  start: 900_000,
  end: 1_800_000,
  status: "ok",
  busy: [[1_100_000, 1_200_000]],
  ts: 1_500_000,
  sig,
  ...patch,
});
describe("free/busy wire", () => {
  test("system transcripts cannot be signed by a program with a general grant", async () => {
    const messages = [helloBytes("peer-a"), requestBytes(request()), replyBytes(reply())];
    for (const bytes of messages) {
      expect(new TextDecoder().decode(bytes).startsWith("yore-system:calendar/")).toBe(true);
      expect(identitySign(bytes, { program: {} as never })).rejects.toThrow(
        "a program may not sign a system credential",
      );
      await Promise.resolve();
    }
  });
  test("program-domain signatures cannot authenticate a request or answer", async () => {
    const privateKey = new Uint8Array(32);
    privateKey[31] = 1;
    const pubkey = bytesToHex(schnorr.getPublicKey(privateKey));
    const programBytes = new TextEncoder().encode("program:calendar/fb");
    const programSignature = bytesToHex(await schnorr.signAsync(programBytes, privateKey));
    const realVerify = (key: string, bytes: Uint8Array, signature: string) =>
      schnorr.verifyAsync(hexToBytes(signature), bytes, hexToBytes(key));
    expect(await realVerify(pubkey, programBytes, programSignature)).toBe(true);

    const forgedRequest = request({ from: pubkey, sig: programSignature });
    expect((await checkRequest(forgedRequest, context({ verify: realVerify }))).reason).toBe(
      "bad signature",
    );

    const forgedReply = reply({ from: pubkey, sig: programSignature });
    expect(
      await checkReply(
        forgedReply,
        {
          id: forgedReply.re,
          pubkey,
          peerId: forgedReply.peerId,
          me: forgedReply.to,
          start: forgedReply.start,
          end: forgedReply.end,
        },
        forgedReply.peerId,
        realVerify,
      ),
    ).toBe(false);
  });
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
    const hello = requiredFixtureValue(
      parseHello({ v: 1, pubkey: alice, peerId: "peer-a", sig }),
      'hello and request bind to sender peer id, request needs no hello requires parseHello({ v: 1, pubkey: alice, peerId: "peer-a", sig })',
    );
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
      [request({ ts: 900_000 }), context(), "stale request"],
      [request({ end: 900_000 }), context(), "invalid range"],
      [request({ end: 900_000 + 15 * 86_400_000 }), context(), "invalid range"],
    ] as const)
      expect((await checkRequest(r, c)).reason).toBe(reason);
    const ctx = context();
    expect((await checkRequest(request(), ctx)).action).toBe("answer");
    expect((await checkRequest(request(), ctx)).reason).toBe("replayed request");
    const busyCtx = context({ recent: new Map([["peer-a", Array(20).fill(1_500_000)]]) });
    expect((await checkRequest(request(), busyCtx)).reason).toBe("rate limit");
    expect(
      (await checkRequest(request(), context({ globalRecent: Array(60).fill(1_500_000) }))).reason,
    ).toBe("rate limit");
    expect((await checkRequest(request({ start: 900_001 }), context())).reason).toBe(
      "invalid range",
    );
  });
  test("cheap drops and signature checks do not read the audience or events", async () => {
    let verified = 0,
      loaded = 0;
    const ctx = context({
      verify: () => {
        return fixturePromise(() => {
          verified++;
          return false;
        });
      },
      lists: () => {
        return fixturePromise(() => {
          loaded++;
          return { correspondents: new Set(), buddies: new Set(), blocked: new Set() };
        });
      },
    });
    expect((await checkRequest(request({ to: alice }), ctx)).reason).toBe("wrong recipient");
    expect(verified).toBe(0);
    expect((await checkRequest(request(), ctx)).reason).toBe("bad signature");
    expect(verified).toBe(1);
    expect(loaded).toBe(0);
    expect(ctx.recent.has("peer-a")).toBe(true);
    const expired = context({ now: 1_600_001, recent: new Map([["old", [1_500_000]]]) });
    await checkRequest(request({ ts: 1_600_001 }), expired);
    expect(expired.recent.has("old")).toBe(false);
  });
  test("replies require asked key, sender, id and matching interval", async () => {
    const pending = {
      id: "1234567890abcdef",
      pubkey: bob,
      peerId: "peer-b",
      me: alice,
      start: 900_000,
      end: 1_800_000,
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
  test("shifted range probes cannot recover event minutes", async () => {
    const base = new Date(2026, 9, 29, 10, 0).getTime();
    const minute = 60_000;
    const events = [{ id: "secret", dtStart: base + 3 * minute, dtEnd: base + 40 * minute }];
    const expected = [[base, base + 45 * minute]];
    for (let shift = 1; shift < 15; shift++) {
      const r = request({ start: base + shift * minute, end: base + 2 * 3_600_000 });
      expect((await checkRequest(r, context({ now: r.ts }))).reason).toBe("invalid range");
      const observed = busyBlocks(
        events,
        base + shift * minute,
        base + 2 * 3_600_000 + shift * minute,
      );
      expect(observed).toEqual(expected);
      for (const [a, b] of observed) {
        expect(a % QUARTER_MS).toBe(0);
        expect(b % QUARTER_MS).toBe(0);
      }
    }
    expect(busyBlocks(events, base, base + 2 * 3_600_000)).toEqual(expected);
  });
  test("rounding before merging hides touching events' count", () => {
    const base = new Date(2026, 9, 29, 10, 0).getTime();
    const minute = 60_000;
    expect(
      busyBlocks(
        [
          { id: "one", dtStart: base, dtEnd: base + minute },
          { id: "two", dtStart: base + 16 * minute, dtEnd: base + 60 * minute },
        ],
        base,
        base + 2 * 3_600_000,
      ),
    ).toEqual([[base, base + 60 * minute]]);
  });
  test("cache preserves refusals and bounds age and size", () => {
    const now = 1_800_000_000_000;
    const id = (n: number) => n.toString(16).padStart(64, "0");
    const refused = {
      fetchedAt: now,
      start: 0,
      end: QUARTER_MS,
      status: "refused" as const,
      busy: [],
    };
    const cache = putCache({}, id(1), refused, now);
    const answer = cachedAnswerFrom(cache, id(1), 0, QUARTER_MS);
    expect(answer?.status).toBe("refused");
    expect(answer?.busy).toEqual([]);
    expect(
      allAnswered([
        requiredFixtureValue(
          answer,
          "cache preserves refusals and bounds age and size requires answer",
        ),
      ]),
    ).toBe(false);
    const many = Object.fromEntries(
      Array.from({ length: 55 }, (_, n) => [id(n), { ...refused, fetchedAt: now - n }]),
    );
    expect(Object.keys(normalizeCache(many, now))).toHaveLength(50);
    expect(
      normalizeCache({ [id(1)]: { ...refused, fetchedAt: now - 31 * 86_400_000 } }, now),
    ).toEqual({});
    expect(cachedAnswerFrom(cache, id(1), 0, 2 * QUARTER_MS)).toBeNull();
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
