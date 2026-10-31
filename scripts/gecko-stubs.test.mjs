import { expect, test } from "bun:test";
import { findNewMissingFunctionStubs, parseMissingFunctionStubs } from "./gecko-stubs.mjs";

test("parses and deduplicates unresolved import stubs from glue", () => {
  const glue = `
    function a() { abort('missing function: _ZN7mozilla2gl2js13HostNestDepthEv'); }
    function b() { abort('missing function: $special.name'); }
    function c() { abort('missing function: _ZN7mozilla2gl2js13HostNestDepthEv'); }
  `;
  expect(parseMissingFunctionStubs(glue)).toEqual([
    "$special.name",
    "_ZN7mozilla2gl2js13HostNestDepthEv",
  ]);
});

test("reports each new stub against the committed baseline", () => {
  const baseline = ["_known", "_gone"];
  const glue = "missing function: _newB; missing function: _known; missing function: _newA";
  expect(findNewMissingFunctionStubs(glue, baseline)).toEqual(["_newA", "_newB"]);
});
