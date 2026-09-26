// store.test.ts — bun-tested leaf logic for Scribe's Dictionary panel model
// and small pure helpers (headless, no DOM).

import { describe, expect, test } from "bun:test";
import {
  buildDictionaryTree,
  buildDictionaryGroups,
  clampSplit,
  pathLabel,
  SPLIT_MIN,
  SPLIT_MAX,
  type AppsRegistry,
} from "./store.ts";

describe("clampSplit", () => {
  test("passes through values inside the range", () => {
    expect(clampSplit(0.5)).toBe(0.5);
  });
  test("clamps below SPLIT_MIN", () => {
    expect(clampSplit(0)).toBe(SPLIT_MIN);
  });
  test("clamps above SPLIT_MAX", () => {
    expect(clampSplit(1)).toBe(SPLIT_MAX);
  });
});

describe("pathLabel", () => {
  test("returns the trailing path segment", () => {
    expect(pathLabel("/Home/Documents/Scribe/hello.wren")).toBe("hello.wren");
  });
  test("falls back to Scribe for a missing path", () => {
    expect(pathLabel(null)).toBe("Scribe");
    expect(pathLabel(undefined)).toBe("Scribe");
    expect(pathLabel("")).toBe("Scribe");
  });
});

describe("buildDictionaryTree", () => {
  test("always includes the Standard Suite group, open by default, first", () => {
    const tree = buildDictionaryTree({});
    expect(tree.length).toBe(1);
    expect(tree[0]?.id).toBe("__standard__");
    expect(tree[0]?.label).toBe("Standard Suite");
    expect(tree[0]?.defaultOpen).toBe(true);
    // 1 subhead + 10 verbs + 1 grouphead + 1 folder-action row.
    expect(tree[0]?.items.length).toBe(13);
  });

  test("apps with no verbs/events are omitted", () => {
    const apps: AppsRegistry = { silent: { label: "Silent" } };
    expect(buildDictionaryGroups(apps)).toEqual([]);
  });

  test("an app with a verb gets a Verbs section with a snippet", () => {
    const apps: AppsRegistry = {
      mail: {
        label: "Mail",
        icon: "px-mail",
        verbs: {
          compose: { description: "Open a compose window.", args: { to: "string" } },
        },
      },
    };
    const groups = buildDictionaryGroups(apps);
    expect(groups.length).toBe(1);
    const group = groups[0]!;
    expect(group.id).toBe("mail");
    expect(group.icon).toBe("mail"); // "px-" prefix stripped
    expect(group.defaultOpen).toBe(false);
    const grouphead = group.items.find((i) => i.kind === "grouphead");
    expect(grouphead).toEqual({ kind: "grouphead", text: "Verbs" });
    const row = group.items.find((i) => i.kind === "row");
    expect(row?.kind).toBe("row");
    if (row?.kind === "row") {
      expect(row.sig).toBe("Mail.compose({to?})".replace("?", "")); // no optional marker
      expect(row.snippet.text).toContain("Mail.compose(");
    }
  });

  test("an app with an event gets an Events section", () => {
    const apps: AppsRegistry = {
      buddies: {
        label: "Buddies",
        events: {
          received: { description: "A message arrived.", payload: { from: "string" } },
        },
      },
    };
    const groups = buildDictionaryGroups(apps);
    const group = groups[0]!;
    const grouphead = group.items.find((i) => i.kind === "grouphead" && i.text === "Events");
    expect(grouphead).toBeDefined();
    const row = group.items.find((i) => i.kind === "row");
    expect(row?.kind).toBe("row");
    if (row?.kind === "row") {
      expect(row.sig).toBe('Bus.on("buddies.received")');
    }
  });

  test("default icon falls back to px-app", () => {
    const apps: AppsRegistry = { x: { label: "X", verbs: { go: {} } } };
    const groups = buildDictionaryGroups(apps);
    expect(groups[0]?.icon).toBe("app");
  });
});
