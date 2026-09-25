import { expect, test } from "bun:test";
import {
  extractExports,
  extractHeader,
  formatJsDoc,
  linkifyInlineCode,
  moduleApiMarkdown,
  systemApiIndexMarkdown,
} from "./api-doc.ts";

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

test("extractExports finds generic functions and type-annotated consts", () => {
  const src = [
    "export function createYoreLink<TEntry extends object>(entry: TEntry) {}",
    "export const STYLES: string[] = ['a', 'b'];",
  ].join("\n");
  const e = extractExports(src);
  const byName = Object.fromEntries(e.map((x) => [x.name, x]));
  expect(byName.createYoreLink.kind).toBe("function");
  expect(byName.createYoreLink.signature).toBe("createYoreLink(entry: TEntry)");
  expect(byName.STYLES.kind).toBe("const");
});

test("moduleApiMarkdown renders header + exports", () => {
  const md = moduleApiMarkdown({
    title: "Notifications",
    path: "sdk/system/notify.js",
    source: SRC,
  });
  expect(md).toContain("# Notifications");
  expect(md).toContain("Module: `sdk/system/notify.js`");
  expect(md).toContain("### `notify(text, opts = {})`");
  expect(md).toContain("_(class)_");
});

test("formatJsDoc builds a params table + returns line, leaves plain text alone", () => {
  expect(formatJsDoc("Just a sentence.")).toBe("Just a sentence.");
  const md = formatJsDoc("Open a thing.\n@param {string} name the name\n@returns {boolean} ok");
  expect(md).toContain("Open a thing.");
  expect(md).toContain("| Parameter | Type | Description |");
  expect(md).toContain("| `name` | `string` | the name |");
  expect(md).toContain("**Returns** `boolean` — ok");
});

test("moduleApiMarkdown renders a See also section from cross-references", () => {
  const md = moduleApiMarkdown({
    title: "Notifications",
    path: "sdk/system/notify.js",
    source: SRC,
    seeAlso: [{ title: "Dialogs", value: "sysapi:sdk/system/dialog.js" }],
  });
  expect(md).toContain("## See also");
  expect(md).toContain("[Dialogs](help://sysapi:sdk/system/dialog.js)");
});

test("linkifyInlineCode links known tokens, skips fences and existing links", () => {
  const map = new Map([
    ["bus.js", "sysapi:sdk/system/bus.js"],
    ["mountWindow", "sysapi:sdk/system/windows/mount.js"],
  ]);
  const out = linkifyInlineCode(
    "Use `mountWindow` and `bus.js`.\n```\n`mountWindow` stays raw\n```\n`unknown` too.",
    map,
  );
  expect(out).toContain("[`mountWindow`](help://sysapi:sdk/system/windows/mount.js)");
  expect(out).toContain("[`bus.js`](help://sysapi:sdk/system/bus.js)");
  expect(out).toContain("`mountWindow` stays raw"); // inside fence, untouched
  expect(out).toContain("`unknown` too."); // not in map
});

test("linkifyInlineCode leaves an already-linked token alone", () => {
  const map = new Map([["x", "sysapi:js/x.js"]]);
  expect(linkifyInlineCode("[`x`](help://sysapi:js/x.js)", map)).toBe(
    "[`x`](help://sysapi:js/x.js)",
  );
});

test("systemApiIndexMarkdown lists grouped links", () => {
  const md = systemApiIndexMarkdown([
    {
      group: "UI",
      items: [{ title: "Notifications", value: "sysapi:sdk/system/notify.js", blurb: "toasts" }],
    },
  ]);
  expect(md).toContain("# System APIs");
  expect(md).toContain("## UI");
  expect(md).toContain("[Notifications](help://sysapi:sdk/system/notify.js) — toasts");
});
