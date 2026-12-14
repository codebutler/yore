import { expect, test } from "bun:test";
import { classModule, ensureImports, typeClassNames } from "./type-imports.ts";

test("a written type's classes, and the modules library classes come from", () => {
  expect(typeClassNames("PressSample(of Button) or Null")).toEqual([
    "PressSample",
    "Button",
    "Null",
  ]);
  expect(classModule("PressSample")).toBe("gui/toolkit");
  expect(classModule("WindowLoadEvent")).toBe("gui/toolkit");
  expect(classModule("Num")).toBeNull();
  expect(classModule("Contact")).toBeNull();
});

test("imports are added once, joining the module's line", () => {
  const src = 'import "gui/toolkit" for Window\n\nclass Window1 is Window {\n}\n';
  const once = ensureImports(src, ["PressSample", "Button", "WindowLoadEvent", "Num"]);
  expect(once).toBe(
    'import "gui/toolkit" for Window, PressSample, Button, WindowLoadEvent\n\nclass Window1 is Window {\n}\n',
  );
  expect(ensureImports(once, ["PressSample", "Button"])).toBe(once);
});
