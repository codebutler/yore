import { test, expect } from "bun:test";
import { lintSource } from "./lint-dom-ban.mjs";

const APP = "js/apps/hello/index.tsx";
const SYS = "js/system/boot.ts";

test("flags document.* in app code", () => {
  expect(lintSource("const x = document.querySelector('a');", APP).length).toBeGreaterThan(0);
});
test("does NOT flag a JSX attribute NAME that collides with a banned global", () => {
  // Window's document-window config prop is named `document` (v1 manifest key).
  // A JSX attribute name is prop-API, not a reference to the DOM global.
  expect(lintSource("const w = <Window document={{ fileIcon: 'file' }} />;", APP)).toEqual([]);
});
test("STILL flags a banned global in a JSX attribute VALUE", () => {
  // Only the NAME is exempt; the value expression is walked normally.
  expect(lintSource("const w = <Window document={document} />;", APP).length).toBeGreaterThan(0);
});
test("allows DOM in js/system", () => {
  expect(lintSource("const x = document.body;", SYS)).toEqual([]);
});
test("allows DOM inside a Webview onLoad callback", () => {
  const code = `Webview({ onLoad: (frameWin) => { frameWin.document.title = 'x'; } });`;
  expect(lintSource(code, APP)).toEqual([]);
});
test("flags DOM in an onLoad that is NOT a Webview prop", () => {
  const code = `Box({ onLoad: () => { document.title = 'x'; } });`;
  expect(lintSource(code, APP).length).toBeGreaterThan(0);
});
test("flags disallowed import from app code", () => {
  expect(lintSource("import x from '../../system/foo.ts';", APP).length).toBeGreaterThan(0);
});
test("allows pc-ui / pc-os imports from app code", () => {
  expect(lintSource("import { Window } from 'pc-ui';\nimport { vfs } from 'pc-os/vfs';", APP)).toEqual([]);
});

// Global member-access back-channels (the bare-identifier check misses these).
test("flags globalThis.document / self.fetch member access", () => {
  expect(lintSource("const x = globalThis.document;", APP).length).toBeGreaterThan(0);
  expect(lintSource("self.fetch('/x');", APP).length).toBeGreaterThan(0);
});
test("flags top['indexedDB'] element access", () => {
  expect(lintSource("const d = top['indexedDB'];", APP).length).toBeGreaterThan(0);
});
test("does NOT flag a non-banned global member (structuredClone)", () => {
  expect(lintSource("globalThis.structuredClone({});", APP)).toEqual([]);
});
test("flags the globalThis.Function eval-equivalent member form", () => {
  expect(lintSource("const f = new globalThis.Function('return 1');", APP).length).toBeGreaterThan(0);
  expect(lintSource("self.Function('x');", APP).length).toBeGreaterThan(0);
});

// Dynamic import() / require() honor the same allowlist as static imports.
test("flags dynamic import() escaping the app dir", () => {
  expect(lintSource("await import('../../system/x.ts');", APP).length).toBeGreaterThan(0);
});
test("flags require() of a system path", () => {
  expect(lintSource("const x = require('/js/system/x.ts');", APP).length).toBeGreaterThan(0);
});
test("allows dynamic import() of an SDK specifier", () => {
  expect(lintSource("await import('pc-os/vfs');", APP)).toEqual([]);
});

// A syntax error must fail loud, not silently pass (the file's ban is unverified).
test("a file that fails to parse is flagged, not silently clean", () => {
  expect(lintSource("const x = (((;", APP).length).toBeGreaterThan(0);
});

// A banned name that is LOCALLY BOUND (the pc-ui `Range` primitive shadows DOM
// `Range`) is the local binding, not the global — exported + called freely.
test("a locally-declared banned name (Range primitive) is not flagged", () => {
  const code = "export function Range(p) { return p; }\nconst x = Range({});";
  expect(lintSource(code, "js/lib/pc-ui/primitives.ts")).toEqual([]);
});
test("an imported banned name (Range) is not flagged", () => {
  const code = "import { Range } from './primitives.ts';\nconst x = Range({});";
  expect(lintSource(code, "js/lib/pc-ui/index.ts")).toEqual([]);
});
test("still flags a bare banned global with NO local binding", () => {
  expect(lintSource("const r = new Range();", APP).length).toBeGreaterThan(0);
  expect(lintSource("const s = new Selection();", APP).length).toBeGreaterThan(0);
});
test("still flags globalThis.Range even when Range is locally bound", () => {
  const code = "function Range(){}\nconst r = globalThis.Range;";
  expect(lintSource(code, APP).length).toBeGreaterThan(0);
});

// The hello-evil negative-test fixture is exempt (it deliberately probes the
// escape so the e2e can prove SES seals it).
test("hello-evil fixture is exempt from the ban", () => {
  expect(lintSource("const x = globalThis.document;", "js/apps/hello-evil/index.tsx")).toEqual([]);
});

// A co-located app bun test is exempt from the IMPORT-ALLOWLIST (it imports
// `bun:test`), but the DOM-ban still applies to it.
test("app *.test.ts may import bun:test (import-allowlist relaxed)", () => {
  const code = "import { test } from 'bun:test';\nimport { App } from './index.tsx';";
  expect(lintSource(code, "js/apps/widget-spec/index.test.ts")).toEqual([]);
});
test("app *.test.ts is STILL subject to the DOM ban", () => {
  expect(lintSource("const x = document.body;", "js/apps/widget-spec/index.test.ts").length).toBeGreaterThan(0);
});
