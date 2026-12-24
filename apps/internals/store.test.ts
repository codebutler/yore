import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// Bun tests for Internals' pure store helpers. Only the DOM-free pieces —
// formatting, registry tree shaping, log filters — are covered here; the
// registry/bus/vfs-backed row builders (listProcessRows, catalogAppRows, …)
// need the live app-registry/vfs modules and are exercised via Playwright.

import { describe, expect, test } from "bun:test";
import {
  formatTs,
  previewPayload,
  formatPayload,
  formatBytes,
  formatAgo,
  shortPeer,
  explicitSchemes,
  schemeIsExplicit,
  pickSep,
  buildRegTree,
  regLeafCount,
  regLeavesUnder,
  toTreeViewNodes,
  displayLeafLabel,
  ancestorPathIds,
  regCrumbs,
  regKeySuggestions,
  tryParseJson,
  registryValuePreview,
  registryValueLanguage,
  jsonFoldRanges,
  busEventMatchesFilter,
  netEventMatchesFilter,
  netBreakdownRows,
  PerfBucketTracker,
  PERF_FRAME_BUF,
} from "./store.ts";

describe("formatTs", () => {
  test("formats ms as seconds, right-padded", () => {
    expect(formatTs(1234)).toBe("    1.23");
  });
});

describe("previewPayload / formatPayload", () => {
  test("previews primitives compactly", () => {
    expect(previewPayload(undefined)).toBe("");
    expect(previewPayload(null)).toBe("null");
    expect(previewPayload("hi")).toBe('"hi"');
    expect(previewPayload(42)).toBe("42");
    expect(previewPayload(true)).toBe("true");
  });
  test("truncates long JSON", () => {
    const long = { s: "x".repeat(200) };
    const out = previewPayload(long);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out.endsWith("…")).toBe(true);
  });
  test("formatPayload retains native non-JSON fallbacks and conversion hooks", () => {
    const calls: unknown[] = [];
    const fn = Object.assign(() => {}, {
      [Symbol.toPrimitive](hint: string) {
        calls.push(this, hint);
        return "function payload";
      },
    });
    expect(previewPayload(fn)).toBe("");
    expect(previewPayload(Symbol("event"))).toBe("");
    expect(formatPayload(fn)).toBe("function payload");
    expect(calls).toEqual([fn, "string"]);
    expect(formatPayload(Symbol("event"))).toBe("Symbol(event)");
    const cyclic: { self?: unknown; [Symbol.toPrimitive](hint: string): string } = {
      [Symbol.toPrimitive](hint) {
        calls.push(this, hint);
        return "cyclic payload";
      },
    };
    cyclic.self = cyclic;
    expect(formatPayload(cyclic)).toBe("cyclic payload");
    expect(calls.slice(-2)).toEqual([cyclic, "string"]);
  });
  test("formatPayload pretty-prints", () => {
    expect(formatPayload({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatPayload(undefined)).toBe("(no payload)");
  });
});

describe("formatBytes", () => {
  test.each([
    [0, "0 B"],
    [500, "500 B"],
    [2048, "2.0 KB"],
    [5 * 1024 * 1024, "5.0 MB"],
  ])("formats %i as %s", (n, expected) => {
    expect(formatBytes(n)).toBe(expected);
  });
});

describe("formatAgo", () => {
  test("buckets by seconds/minutes/hours", () => {
    const now = 1_000_000;
    expect(formatAgo(now - 5_000, now)).toBe("5s ago");
    expect(formatAgo(now - 65_000, now)).toBe("1m ago");
    expect(formatAgo(now - 3_700_000, now)).toBe("1h ago");
  });
});

describe("shortPeer", () => {
  test("elides long ids", () => {
    expect(shortPeer(null)).toBe("?");
    expect(shortPeer("abcdefghijklmnop")).toBe("abcdef…op");
    expect(shortPeer(["short", "abcdefghijklmnop"])).toBe("short, abcdef…op");
  });
});

describe("scheme helpers", () => {
  test("explicitSchemes joins scheme + schemes", () => {
    expect(explicitSchemes({ scheme: "mail" })).toBe("mail");
    expect(explicitSchemes({ schemes: ["a", "b"] })).toBe("a, b");
    expect(explicitSchemes({})).toBe("");
  });
  test("schemeIsExplicit checks declared schemes", () => {
    expect(schemeIsExplicit({ scheme: "mail" }, "mail")).toBe(true);
    expect(schemeIsExplicit({ scheme: "mail" }, "chat")).toBe(false);
    expect(schemeIsExplicit(undefined, "mail")).toBe(false);
  });
});

describe("registry key tree", () => {
  test("pickSep prefers dot, then colon, then slash", () => {
    expect(pickSep("a.b:c")).toBe(".");
    expect(pickSep("a:b/c")).toBe(":");
    expect(pickSep("a/b")).toBe("/");
    expect(pickSep("flat")).toBe(null);
  });

  test("builds a nested tree from dotted keys", () => {
    const tree = buildRegTree(["yore.foo.bar", "yore.foo.baz", "yore.top", "flat"]);
    expect(tree.leaves).toEqual(["flat"]);
    expect([...tree.branches.keys()]).toEqual(["yore"]);
    const yore = requiredFixtureValue(
      tree.branches.get("yore"),
      'builds a nested tree from dotted keys requires tree.branches.get("yore")',
    );
    expect(yore.leaves).toEqual(["yore.top"]);
    expect([...yore.branches.keys()]).toEqual(["foo"]);
    const foo = requiredFixtureValue(
      yore.branches.get("foo"),
      'builds a nested tree from dotted keys requires yore.branches.get("foo")',
    );
    expect(foo.leaves).toEqual(["yore.foo.bar", "yore.foo.baz"]);
  });

  test("regLeafCount counts across branches", () => {
    const tree = buildRegTree(["a.x", "a.y", "b"]);
    expect(regLeafCount(tree)).toBe(3);
  });

  test("regLeavesUnder scopes to a branch path", () => {
    const tree = buildRegTree(["a.x", "a.y", "b"]);
    expect(regLeavesUnder(tree, null)).toEqual(["a.x", "a.y", "b"]);
    expect(regLeavesUnder(tree, "a")).toEqual(["a.x", "a.y"]);
    expect(regLeavesUnder(tree, "missing")).toEqual([]);
  });

  test("toTreeViewNodes matches the toolkit TreeNode shape", () => {
    const tree = buildRegTree(["a.x", "a.y", "b"]);
    const nodes = toTreeViewNodes(tree, "");
    const branch = requiredFixtureValue(
      nodes.find((n) => n.id === "a"),
      'toTreeViewNodes matches the toolkit TreeNode shape requires nodes.find((n) => n.id === "a")',
    );
    expect(branch.count).toBe(2);
    expect(branch.children?.map((c) => c.id)).toEqual(["a.x", "a.y"]);
    const leaf = requiredFixtureValue(
      nodes.find((n) => n.id === "b"),
      'toTreeViewNodes matches the toolkit TreeNode shape requires nodes.find((n) => n.id === "b")',
    );
    expect(leaf.label).toBe("b");
  });

  test("displayLeafLabel strips the branch prefix", () => {
    expect(displayLeafLabel("yore.foo.bar", "yore|foo")).toBe("bar");
    expect(displayLeafLabel("flat", "")).toBe("flat");
  });

  test("ancestorPathIds walks every separator level", () => {
    expect(ancestorPathIds("yore.foo.bar")).toEqual(["yore", "yore|foo"]);
    expect(ancestorPathIds("flat")).toEqual([]);
  });

  test("tryParseJson only parses JSON-shaped strings", () => {
    expect(tryParseJson('{"a":1}')).toEqual({ a: 1 });
    expect(tryParseJson("true")).toBe(true);
    expect(tryParseJson("hello world")).toBeUndefined();
    expect(tryParseJson("")).toBeUndefined();
  });

  test("registryValuePreview pretty-prints JSON, passes through plain text, flags large values", () => {
    expect(registryValuePreview('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(registryValuePreview("hello")).toBe("hello");
    const big = "x".repeat(50 * 1024 + 1);
    expect(registryValuePreview(big)).toContain("characters)");
  });
});

describe("bus/network log filters", () => {
  test("busEventMatchesFilter is case-insensitive substring", () => {
    const evt = { id: 1, ts: 0, topic: "yore.Foo.Changed", payload: null, kind: "signal" as const };
    expect(busEventMatchesFilter(evt, "")).toBe(true);
    expect(busEventMatchesFilter(evt, "foo")).toBe(true);
    expect(busEventMatchesFilter(evt, "bar")).toBe(false);
  });

  test("netEventMatchesFilter checks action/room/peer/direction", () => {
    const evt = {
      ts: 0,
      direction: "tx" as const,
      action: "join",
      roomId: "lobby",
      peerId: "abc123",
      size: 10,
    };
    expect(netEventMatchesFilter(evt, "")).toBe(true);
    expect(netEventMatchesFilter(evt, "join")).toBe(true);
    expect(netEventMatchesFilter(evt, "lobby")).toBe(true);
    expect(netEventMatchesFilter(evt, "abc123")).toBe(true);
    expect(netEventMatchesFilter(evt, "tx")).toBe(true);
    expect(netEventMatchesFilter(evt, "nope")).toBe(false);
  });

  test("netBreakdownRows aggregates by action, sorted by traffic", () => {
    const log = [
      { ts: 0, direction: "tx" as const, action: "join", size: 10 },
      { ts: 0, direction: "rx" as const, action: "join", size: 20 },
      { ts: 0, direction: "tx" as const, action: "leave", size: 5 },
    ];
    const rows = netBreakdownRows(log);
    expect(rows[0]).toEqual({ action: "join", tx: 1, rx: 1, txBytes: 10, rxBytes: 20 });
    expect(rows[1]).toEqual({ action: "leave", tx: 1, rx: 0, txBytes: 5, rxBytes: 0 });
  });
});

describe("PerfBucketTracker", () => {
  test("commitBucket reports the worst-case frame time in the bucket", () => {
    const t = new PerfBucketTracker();
    t.recordFrame(5);
    t.recordFrame(16.7);
    t.recordFrame(8);
    const sample = t.commitBucket(0.25);
    expect(sample.shownFrameTime).toBeCloseTo(16.7);
    expect(sample.shownHeapPct).toBe(0.25);
    expect(sample.frameCount).toBe(1);
    expect(sample.frameIdx).toBe(1);
    expect(t.lastFrameMs).toBe(8);
  });

  test("bucketMax resets after commit", () => {
    const t = new PerfBucketTracker();
    t.recordFrame(50);
    t.commitBucket(0);
    t.recordFrame(4);
    const sample = t.commitBucket(0);
    expect(sample.shownFrameTime).toBe(4);
  });

  test("frameIdx wraps around the ring buffer", () => {
    const t = new PerfBucketTracker();
    let sample = t.commitBucket(0);
    for (let i = 1; i < PERF_FRAME_BUF; i++) sample = t.commitBucket(0);
    expect(sample.frameIdx).toBe(0);
    expect(sample.frameCount).toBe(PERF_FRAME_BUF);
    // One more commit wraps back into slot 0, overwriting the oldest bucket.
    sample = t.commitBucket(0);
    expect(sample.frameIdx).toBe(1);
    expect(sample.frameCount).toBe(PERF_FRAME_BUF + 1);
  });

  test("peak() is the max committed frame time within the ring buffer", () => {
    const t = new PerfBucketTracker();
    t.recordFrame(10);
    t.commitBucket(0);
    t.recordFrame(40);
    t.commitBucket(0);
    t.recordFrame(20);
    t.commitBucket(0);
    expect(t.peak()).toBe(40);
  });
});

test("registry values that parse as JSON edit as JSON", () => {
  expect(registryValueLanguage('{"a":1}')).toBe("json");
  expect(registryValueLanguage("[1,2]")).toBe("json");
  expect(registryValueLanguage("plain words")).toBe(null);
});

test("JSON folds every multi-line object and array, ignoring braces in strings", () => {
  const text = JSON.stringify({ a: [1, 2], b: { c: "{not a fold}" }, d: 1 }, null, 2);
  expect(jsonFoldRanges(text)).toEqual([
    { from: 1, to: 10 },
    { from: 2, to: 5 },
    { from: 6, to: 8 },
  ]);
  expect(jsonFoldRanges('{"a": 1}')).toEqual([]);
});

describe("the registry's address field", () => {
  test("a key's crumbs are its branches, each selectable, then the key", () => {
    expect(regCrumbs({ kind: "leaf", key: "yore.files.versionsDebug" })).toEqual([
      { label: "yore", address: "yore" },
      { label: "files", address: "yore|files" },
      { label: "versionsDebug" },
    ]);
  });
  test("a branch's crumbs end on the branch itself", () => {
    expect(regCrumbs({ kind: "branch", path: "yore|files" })).toEqual([
      { label: "yore", address: "yore" },
      { label: "files" },
    ]);
    expect(regCrumbs({ kind: "leaf", key: "flat" })).toEqual([{ label: "flat" }]);
  });
  test("suggestions put keys that start with the text first", () => {
    const keys = ["a.files", "yore.files.x", "yore.saver"];
    expect(regKeySuggestions(keys, "yore")).toEqual(["yore.files.x", "yore.saver"]);
    expect(regKeySuggestions(keys, "files")).toEqual(["a.files", "yore.files.x"]);
    expect(regKeySuggestions(keys, "")).toEqual([]);
  });
});
