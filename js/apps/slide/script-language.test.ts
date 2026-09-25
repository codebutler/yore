// Slide's button-script provider through the real language service: the
// prelude's `Slide` class and `G` resolve, complete and declare; nothing the
// runtime lacks (a receiver, a card object) is offered.

import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import {
  completionMembersAt,
  completionSymbolsAt,
} from "../../../sdk/platform/renderer/code-editor-completion.ts";
import { loadWrenLibrary, type WrenLibrary } from "../../../sdk/wren/language/library.ts";
import { createWrenLanguageService } from "../../../sdk/wren/language/service.ts";
import { SCRIPT_UNIT, slideScriptProvider } from "./script-language.ts";

const ROOT = join(import.meta.dir, "../../..");
let library: WrenLibrary;
beforeAll(async () => {
  library = await loadWrenLibrary((path) => Bun.file(join(ROOT, path)).text(), {});
});

const SCRIPT = 'Slide.next()\nG["n"] = Slide.count\nSlide.current.abs\n';
const svc = () =>
  createWrenLanguageService({
    library: () => library,
    provider: slideScriptProvider(() => SCRIPT),
  });

test("Slide's members come from the prelude, described", () => {
  const scope = svc().completionScope(SCRIPT_UNIT);
  const names = completionMembersAt(scope, ["Slide"], 1)?.map((m) => m.name) ?? [];
  for (const name of ["next", "previous", "first", "last", "go", "goTo", "count", "current"])
    expect(names).toContain(name);
  expect(svc().hover(SCRIPT_UNIT, "Slide.next", { line: 1, col: 7 })?.detail).toBe(
    "Go to the next card.",
  );
});

test("typed chains: count and current are numbers; G is a Map", () => {
  const scope = svc().completionScope(SCRIPT_UNIT);
  expect(completionMembersAt(scope, ["Slide", "current"], 3)?.map((m) => m.name)).toContain("abs");
  expect(completionMembersAt(scope, ["G"], 2)?.map((m) => m.name)).toContain("keys");
});

test("Go to Definition lands in Slide's generated declaration", () => {
  const s = svc();
  expect(s.definition(SCRIPT_UNIT, "Slide.next", { line: 1, col: 7 })).toMatchObject({
    kind: "declaration",
    className: "Slide",
    member: "next",
  });
  expect(s.declaration("Slide")?.source).toContain("class Slide {");
});

test("no receiver: top-level `this` is not offered", () => {
  const scope = svc().completionScope(SCRIPT_UNIT);
  expect(completionSymbolsAt(scope, 1).some((sym) => sym.name === "this")).toBe(false);
});
