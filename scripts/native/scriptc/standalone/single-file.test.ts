import { describe, expect, test } from "bun:test";
import { embeddedResourcesModule, sidecarRefusal } from "./single-file.ts";

describe("embeddedResourcesModule", () => {
  test("imports every resource as a file and lists them", () => {
    const source = embeddedResourcesModule(["fonts/VT323.ttf", "img/icons/a b.svg", "LICENSE"]);
    expect(source).toBe(
      [
        'import r0 from "./app/fonts/VT323.ttf" with { type: "file" };',
        'import r1 from "./app/img/icons/a b.svg" with { type: "file" };',
        'import r2 from "./app/LICENSE" with { type: "file" };',
        "export const embedded: readonly string[] = [r0, r1, r2];",
        "",
      ].join("\n"),
    );
  });

  test("an empty set still exports a list", () => {
    expect(embeddedResourcesModule([])).toBe("export const embedded: readonly string[] = [];\n");
  });

  test("refuses a path a specifier cannot carry", () => {
    expect(() => embeddedResourcesModule(["img/a?b.png"])).toThrow(/a\?b\.png/);
    expect(() => embeddedResourcesModule(["img/a#b.png"])).toThrow(/a#b\.png/);
  });
});

describe("sidecarRefusal", () => {
  test("refuses native code a single file cannot load from its own payload", () => {
    expect(sidecarRefusal("vendor/x/libfoo.dylib")).toMatch(/libfoo\.dylib/);
    expect(sidecarRefusal("vendor/x/addon.node")).toMatch(/addon\.node/);
    expect(sidecarRefusal("vendor/X.framework/X")).toMatch(/X\.framework/);
  });

  test("passes ordinary resources", () => {
    expect(sidecarRefusal("fonts/VT323.ttf")).toBeNull();
    expect(sidecarRefusal("vendor/wren/wren.wasm")).toBeNull();
    expect(sidecarRefusal("docs/node-notes.md")).toBeNull();
  });
});
