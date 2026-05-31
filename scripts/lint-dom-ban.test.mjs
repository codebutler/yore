import { test, expect } from "bun:test";
import { lintSource } from "./lint-dom-ban.mjs";

const APP = "js/apps/hello/index.tsx";
const SYS = "js/system/boot.ts";

test("flags document.* in app code", () => {
  expect(lintSource("const x = document.querySelector('a');", APP).length).toBeGreaterThan(0);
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
