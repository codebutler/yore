import { describe, test, expect } from "bun:test";
import {
  contentChanged,
  payloadSize,
  pruneVersions,
  DEFAULT_BYTE_BUDGET,
} from "./versions-policy.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("contentChanged", () => {
  test("body edit counts", () => {
    expect(contentChanged({ body: "a" }, { body: "b" })).toBe(true);
  });
  test("identical body does not", () => {
    expect(contentChanged({ body: "a" }, { body: "a" })).toBe(false);
  });
  test("metadata-only change does not", () => {
    expect(
      contentChanged(
        { body: "a", name: "x", icon: "px-a" },
        { body: "a", name: "y", icon: "px-b" },
      ),
    ).toBe(false);
  });
  test("null vs undefined content treated as equal", () => {
    expect(contentChanged({ body: null }, {})).toBe(false);
  });
  test("gaining a body counts", () => {
    expect(contentChanged({}, { body: "new" })).toBe(true);
  });
  test("losing a body counts", () => {
    expect(contentChanged({ body: "old" }, {})).toBe(true);
  });
  test("alias target change counts", () => {
    expect(contentChanged({ target: "/a" }, { target: "/b" })).toBe(true);
  });
  test("blob identity: same object is unchanged, new object counts", () => {
    const blob = { size: 5 }; // stand-in — comparison is identity either way
    expect(contentChanged({ blob }, { blob })).toBe(false);
    expect(contentChanged({ blob }, { blob: { size: 5 } })).toBe(true);
  });
  test("forks identity: same bag is unchanged, new bag counts", () => {
    const forks = { rsrc: { size: 9 } };
    expect(contentChanged({ blob: null, forks }, { forks })).toBe(false);
    expect(contentChanged({ forks }, { forks: { rsrc: forks.rsrc } })).toBe(true);
    expect(contentChanged({}, { forks })).toBe(true);
  });
});

describe("payloadSize", () => {
  test("string body uses length", () => {
    expect(payloadSize({ body: "hello" })).toBe(5);
  });
  test("blob uses .size", () => {
    expect(payloadSize({ blob: { size: 1234 } })).toBe(1234);
  });
  test("no payload is zero", () => {
    expect(payloadSize({ type: "folder" })).toBe(0);
    expect(payloadSize(null)).toBe(0);
  });
  test("forks add to the payload", () => {
    expect(payloadSize({ blob: { size: 100 }, forks: { rsrc: { size: 50 } } })).toBe(150);
    expect(payloadSize({ forks: { rsrc: { size: 50 }, extra: { size: 5 } } })).toBe(55);
    expect(payloadSize({ blobs: [{ size: 40 } as Blob, { size: 60 } as Blob] })).toBe(100);
  });
});

describe("pruneVersions", () => {
  const now = 100 * DAY; // arbitrary fixed clock, bucket-aligned-ish
  const v = (vid: number, ts: number, size = 10) => ({ vid, ts, size });

  test("empty input drops nothing", () => {
    expect(pruneVersions([], now)).toEqual([]);
  });

  test("keeps everything from the last hour", () => {
    const versions = [
      v(1, now - 50 * 60 * 1000),
      v(2, now - 30 * 60 * 1000),
      v(3, now - 60 * 1000),
    ];
    expect(pruneVersions(versions, now)).toEqual([]);
  });

  test("collapses 1h–24h old versions to one per hour bucket (oldest kept)", () => {
    const base = now - 3 * HOUR; // start of an old window
    const versions = [
      v(1, base + 1000), // hour bucket A — oldest, kept
      v(2, base + 2000), // bucket A — dropped
      v(3, base + 3000), // bucket A — dropped
      v(4, base + HOUR + 1000), // bucket B — kept
    ];
    expect(pruneVersions(versions, now).sort((a, b) => a - b)).toEqual([2, 3]);
  });

  test("collapses >24h old versions to one per day bucket", () => {
    const dayStart = Math.floor((now - 3 * DAY) / DAY) * DAY;
    const versions = [
      v(1, dayStart + 1000), // day bucket — oldest, kept
      v(2, dayStart + 5 * HOUR), // same day — dropped
      v(3, dayStart + 10 * HOUR), // same day — dropped
      v(4, dayStart + DAY + 1000), // next day — kept
    ];
    expect(pruneVersions(versions, now).sort((a, b) => a - b)).toEqual([2, 3]);
  });

  test("newest version is always kept even in a crowded bucket", () => {
    const base = now - 3 * HOUR;
    const versions = [v(1, base + 1000), v(2, base + 2000)];
    // vid 2 is the newest overall → kept despite losing the bucket.
    expect(pruneVersions(versions, now)).toEqual([]);
  });

  test("same-ts versions tie-break by vid (later insert is newest)", () => {
    const ts = now - 2 * HOUR;
    const versions = [v(1, ts), v(2, ts), v(3, ts)];
    // Bucket keeps oldest (vid 1); newest overall (vid 3) also kept.
    expect(pruneVersions(versions, now).sort((a, b) => a - b)).toEqual([2]);
  });

  test("byte budget sheds oldest survivors, never the newest", () => {
    const versions = [
      v(1, now - 10 * 60 * 1000, 600),
      v(2, now - 5 * 60 * 1000, 600),
      v(3, now - 60 * 1000, 600),
    ];
    expect(pruneVersions(versions, now, { byteBudget: 1200 }).sort((a, b) => a - b)).toEqual([1]);
    // Even one oversized newest version survives.
    expect(pruneVersions([v(9, now - 1000, 5000)], now, { byteBudget: 100 })).toEqual([]);
  });

  test("byte budget spares the version before one that is no earlier state, or may not stay", () => {
    const versions = [
      v(1, now - 10 * 60 * 1000, 600),
      v(2, now - 5 * 60 * 1000, 600),
      { ...v(3, now - 60 * 1000), parts: [], live: true },
    ];
    expect(pruneVersions(versions, now, { byteBudget: 100 })).toEqual([1]);
    const pending = [...versions.slice(0, 2), { ...v(3, now - 60 * 1000), pending: true }];
    expect(pruneVersions(pending, now, { byteBudget: 100 })).toEqual([1]);
  });

  test("named versions are never pruned and do not count toward the budget", () => {
    const named = { vid: 1, ts: now - 30 * DAY, size: 5000, label: "Sent to Ada" };
    const versions = [
      named,
      { vid: 2, ts: now - 30 * DAY + 1000, size: 10 }, // same day bucket as vid 1
      v(3, now - 60 * 1000, 600),
      v(4, now - 1000, 600),
    ];
    // vid 2 is its day's keeper (the named one does not take a bucket slot).
    expect(pruneVersions(versions, now, { byteBudget: 1300 })).toEqual([]);
    expect(pruneVersions(versions, now, { byteBudget: 1000 })).toEqual([2, 3]);
    // Un-named, it is an ordinary version again: its day bucket keeps one.
    const plain = [{ ...named, label: null }, { vid: 2, ts: named.ts + 1, size: 1 }, v(5, now)];
    expect(pruneVersions(plain, now)).toEqual([2]);
  });

  test("protected versions survive thinning and go last under budget pressure", () => {
    const base = now - 3 * HOUR;
    const versions = [v(1, base + 1000), v(2, base + 2000), v(3, base + 3000), v(9, now - 1000)];
    // vid 2 is a session boundary: kept though its bucket's keeper is vid 1.
    expect(pruneVersions(versions, now, { protectedVids: new Set([2]) })).toEqual([3]);
    // Under a tight budget the unprotected vid 1 goes before the protected vid 2.
    expect(
      pruneVersions(versions, now, { protectedVids: new Set([2]), byteBudget: 20 }).sort(
        (a, b) => a - b,
      ),
    ).toEqual([1, 3]);
  });

  test("default budget is generous", () => {
    expect(DEFAULT_BYTE_BUDGET).toBeGreaterThan(1024 * 1024);
  });
});
