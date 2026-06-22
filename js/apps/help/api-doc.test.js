import { expect, test } from "bun:test";
import {
  extractExports,
  extractHeader,
  moduleApiMarkdown,
  systemApiIndexMarkdown,
} from "./api-doc.js";

const SRC = `// notify.js — minimal transient desktop notifications (toasts).
// This is the ONE notification surface — apps must not hand-roll toasts.

let container = null;

// Show a toast. Returns nothing.
export function notify(text, opts = {}) {
  return container;
}

/**
 * Sticky progress toast with a live bar.
 */
export function notifyProgress(text, opts = {}) {}

export const DEFAULT_TIMEOUT = 4500;

export const make = (a, b) => a + b;

export class Toaster {}
`;

test("extractHeader pulls the leading // block, stripped of markers", () => {
  const h = extractHeader(SRC);
  expect(h.startsWith("notify.js — minimal transient")).toBe(true);
  expect(h).toContain("ONE notification surface");
  expect(h).not.toContain("//");
});

test("extractHeader handles a /* */ block header", () => {
  const h = extractHeader("/*\n * Header line.\n */\nexport const x = 1;\n");
  expect(h).toBe("Header line.");
});

test("extractExports finds functions, arrow consts, constants and classes", () => {
  const e = extractExports(SRC);
  const names = e.map((x) => x.name);
  expect(names).toEqual(["notify", "notifyProgress", "DEFAULT_TIMEOUT", "make", "Toaster"]);
  const byName = Object.fromEntries(e.map((x) => [x.name, x]));
  expect(byName.notify.signature).toBe("notify(text, opts = {})");
  expect(byName.notify.kind).toBe("function");
  expect(byName.make.signature).toBe("make(a, b)");
  expect(byName.DEFAULT_TIMEOUT.kind).toBe("const");
  expect(byName.Toaster.kind).toBe("class");
});

test("extractExports attaches the preceding doc comment", () => {
  const byName = Object.fromEntries(extractExports(SRC).map((x) => [x.name, x]));
  expect(byName.notify.doc).toBe("Show a toast. Returns nothing.");
  expect(byName.notifyProgress.doc).toContain("Sticky progress toast");
});

test("multi-line param lists collapse to name(…)", () => {
  const e = extractExports("export function customDialog({\n  title,\n  body,\n}) {}\n");
  expect(e[0].signature).toBe("customDialog(…)");
});

test("moduleApiMarkdown renders header + exports", () => {
  const md = moduleApiMarkdown({ title: "Notifications", path: "js/notify.js", source: SRC });
  expect(md).toContain("# Notifications");
  expect(md).toContain("Module: `js/notify.js`");
  expect(md).toContain("### `notify(text, opts = {})`");
  expect(md).toContain("_(class)_");
});

test("systemApiIndexMarkdown lists grouped links", () => {
  const md = systemApiIndexMarkdown([
    {
      group: "UI",
      items: [{ title: "Notifications", value: "sysapi:js/notify.js", blurb: "toasts" }],
    },
  ]);
  expect(md).toContain("# System APIs");
  expect(md).toContain("## UI");
  expect(md).toContain("[Notifications](help://sysapi:js/notify.js) — toasts");
});
