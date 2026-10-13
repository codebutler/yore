// The type notation's own names (`Any` and the refinements) must never be a
// class anywhere a program can reach one: the core, the desktop library, a
// generated binding, a library module written in Wren, or a scriptable
// app's class. Each collision so far — gui/drawing's `Path` (T5c), the Text
// app's `Text` (T6) — made an annotation mean the wrong thing.

import { expect, test } from "bun:test";
import { join } from "node:path";
import { TEST_APP_TABLE as APP_TABLE } from "../../../test-fixtures/test-app-table.ts";
import type { AppsRegistry } from "../../system/scripting/internal/dictionary-model.ts";
import { loadWrenLibrary } from "../language/library.ts";
import { RESERVED_TYPE_NAMES } from "./model.ts";

const ROOT = join(import.meta.dir, "../../..");

test("no library class takes a name the type notation reserves", async () => {
  const library = await loadWrenLibrary(
    (path) => Bun.file(join(ROOT, path)).text(),
    APP_TABLE as AppsRegistry,
  );
  // Not vacuous: the core, a binding and an app class are all there.
  for (const name of ["List", "Button", "Calc"]) expect(library.classes.has(name)).toBe(true);
  const taken = [...library.classes.keys()].filter((name) => RESERVED_TYPE_NAMES.has(name));
  expect(taken).toEqual([]);
});
