import { expect, test } from "bun:test";
import { classModule, ensureImports, typeClassNames } from "./type-imports.ts";

test("a written type's classes, and the modules library classes come from", () => {
  expect(typeClassNames("PressSample(of Button) or Null")).toEqual([
    "PressSample",
    "Button",
    "Null",
  ]);
  expect(classModule("PressSample")).toBe("gui/toolkit");
  expect(classModule("FormLoadEvent")).toBe("gui/form");
  expect(classModule("Num")).toBeNull();
  expect(classModule("Contact")).toBeNull();
});

test("imports are added once, joining the module's line", () => {
  const src = 'import "gui/form" for Form\n\nclass Form1 is Form {\n}\n';
  const once = ensureImports(src, ["PressSample", "Button", "FormLoadEvent", "Num"]);
  expect(once).toBe(
    'import "gui/form" for Form, FormLoadEvent\nimport "gui/toolkit" for PressSample, Button\n\nclass Form1 is Form {\n}\n',
  );
  expect(ensureImports(once, ["PressSample", "Button"])).toBe(once);
});
