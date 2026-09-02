import { describe, expect, test } from "bun:test";
import { migrateSource, parseArgs } from "./migrate-toolkit-class-imports.mjs";

describe("migrate-toolkit-class-imports", () => {
  test("rewrites legacy named imports while preserving local names and syntax", () => {
    const before = [
      'import type { Box, Window as Panel } from "../sdk/gui/toolkit.ts";',
      'import { Widget as Base, SplitView, "Box" as Quoted } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/toolkit.ts?cache=1";',
      "",
      "const unchanged = true;",
    ].join("\n");

    const result = migrateSource("fixture.ts", before);

    expect(result.text).toBe(
      [
        'import type { RBox as Box, RWindow as Panel } from "../sdk/gui/toolkit.ts";',
        'import { RWidget as Base, RSplitView as SplitView, "RBox" as Quoted } from "../sdk/gui/toolkit.ts";',
        'import { Box } from "../sdk/gui/toolkit.ts?cache=1";',
        "",
        "const unchanged = true;",
      ].join("\n"),
    );
    expect(result.changes).toHaveLength(5);
  });

  test("is idempotent and ignores namespace or unrelated imports", () => {
    const source = [
      'import * as Toolkit from "../sdk/gui/toolkit.ts";',
      'import { RBox as Box, Button } from "../sdk/gui/toolkit.ts";',
      'import { Box } from "../sdk/gui/widgets/box.ts";',
    ].join("\n");

    const result = migrateSource("fixture.ts", source);

    expect(result.text).toBe(source);
    expect(result.changes).toHaveLength(0);
  });

  test("accepts only explicit source paths and --write", () => {
    expect(parseArgs(["--write", "js/example.tsx"])).toEqual({
      help: false,
      write: true,
      paths: ["js/example.tsx"],
    });
    expect(() => parseArgs(["--nope", "js/example.ts"])).toThrow("unknown argument");
    expect(() => parseArgs([])).toThrow("at least one");
  });
});
