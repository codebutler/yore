import { test, expect } from "bun:test";
import { lintSource, projectRuleScan } from "./lint-dom-ban.mjs";

const APP = "js/apps/calc/index.tsx";
const SYS = "js/runtime/boot/boot.ts";
const WIDGET = "js/ui/widgets/foo.tsx";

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
test("allows DOM in js/runtime (host realm)", () => {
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
  expect(lintSource("await import('../../runtime/x.ts');", APP).length).toBeGreaterThan(0);
});
test("flags require() of a system path", () => {
  expect(lintSource("const x = require('/js/runtime/boot/x.ts');", APP).length).toBeGreaterThan(0);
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
  expect(lintSource(code, "js/ui/primitives.ts")).toEqual([]);
});
test("an imported banned name (Range) is not flagged", () => {
  const code = "import { Range } from './primitives.ts';\nconst x = Range({});";
  expect(lintSource(code, "js/ui/index.ts")).toEqual([]);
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
  expect(lintSource("const x = globalThis.document;", "js/test-apps/hello-evil/index.tsx")).toEqual([]);
});

// A co-located app bun test is exempt from the IMPORT-ALLOWLIST (it imports
// `bun:test`), but the DOM-ban still applies to it.
test("app *.test.ts may import bun:test (import-allowlist relaxed)", () => {
  const code = "import { test } from 'bun:test';\nimport { App } from './index.tsx';";
  expect(lintSource(code, "js/test-apps/widget-spec/index.test.ts")).toEqual([]);
});
test("app *.test.ts is STILL subject to the DOM ban", () => {
  expect(lintSource("const x = document.body;", "js/test-apps/widget-spec/index.test.ts").length).toBeGreaterThan(0);
});

// ── projectRuleScan: v2 convention checks. These return findings tagged with
//    `rule`. post-hoc-attrs is HARD (the runner routes it into the exit code);
//    history-comment / adhoc-style-spread / cb-px-classname stay report-only. ──

const rules = (code, file = APP) => projectRuleScan(code, file).map((f) => f.rule);

// (a) post-hoc-attrs (HARD — gates the exit code)
test("flags post-hoc spec.attrs = stamping", () => {
  expect(rules("const s = Box({});\ns.attrs = { 'data-x': '' };")).toContain("post-hoc-attrs");
});
test("does NOT flag reading or destructuring .attrs", () => {
  expect(rules("const a = spec.attrs;\nconst { attrs } = spec;")).not.toContain("post-hoc-attrs");
});

// (b) history-comment (matched in COMMENT text only)
test("flags history/mistake comment markers", () => {
  expect(rules("// DEAD CSS — no render site\nconst x = 1;")).toContain("history-comment");
  expect(rules("// the inner box was ALWAYS a square\nconst x = 1;")).toContain("history-comment");
  expect(rules("// red second hand (was amber)\nconst x = 1;")).toContain("history-comment");
  expect(rules("// Lessons-from-v1 header\nconst x = 1;")).toContain("history-comment");
  expect(rules("// the legacy path is gone\nconst x = 1;")).toContain("history-comment");
});
test("does NOT flag 'was' inside a STRING literal (only comments)", () => {
  expect(rules('const msg = "it was here";')).not.toContain("history-comment");
});

// (c) adhoc-style-spread (3+ spreads in a style context)
test("flags 3+ style spreads in a StyleObject var", () => {
  const code = "const style: StyleObject = { ...a, ...b, ...c };";
  expect(rules(code, WIDGET)).toContain("adhoc-style-spread");
});
test("flags 3+ spreads in a style JSX attr", () => {
  expect(rules("const n = <Box style={{ ...a, ...b, ...c }} />;", WIDGET)).toContain("adhoc-style-spread");
});
test("does NOT flag 2 style spreads, nor 3 spreads in a NON-style object", () => {
  expect(rules("const style: StyleObject = { ...a, ...b };", WIDGET)).not.toContain("adhoc-style-spread");
  expect(rules("const merged = { ...a, ...b, ...c };", WIDGET)).not.toContain("adhoc-style-spread");
});

// (d) cb-px-classname (pc-ui widget .tsx only; class VALUE only)
test("flags a cb-/px- classname used as a class value in a pc-ui widget", () => {
  expect(rules('const n = <Box class="cb-foo" />;', WIDGET)).toContain("cb-px-classname");
  expect(rules('const n = Box({ className: "px-trash" });', WIDGET)).toContain("cb-px-classname");
});
test("does NOT flag a px- glyph NAME passed as a non-class value (Icon name)", () => {
  expect(rules('const n = Icon({ name: "px-folder" });', WIDGET)).not.toContain("cb-px-classname");
});
test("does NOT flag cb-/px- inside a comment", () => {
  expect(rules('// resolves "px-folder" to the masked SVG\nconst x = 1;', WIDGET)).not.toContain("cb-px-classname");
});
test("cb-px-classname rule is scoped to pc-ui widgets, not arbitrary app code", () => {
  expect(rules('const n = <Box class="cb-foo" />;', APP)).not.toContain("cb-px-classname");
});

// Scope: declarations / test files / hello-evil are exempt from the project rules.
test("projectRuleScan skips .d.ts, *.test, and hello-evil", () => {
  const probe = "const s = Box({});\ns.attrs = { x: '' };";
  expect(projectRuleScan(probe, "js/ui/types.d.ts")).toEqual([]);
  expect(projectRuleScan(probe, "js/apps/foo/index.test.ts")).toEqual([]);
  expect(projectRuleScan(probe, "js/test-apps/hello-evil/index.tsx")).toEqual([]);
});
