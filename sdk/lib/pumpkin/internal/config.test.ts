import { describe, expect, test } from "bun:test";
import { buildPumpkinLua, PUMPKIN_DIMENSIONS, sanitizeInstallName } from "./config.ts";

describe("PUMPKIN_DIMENSIONS", () => {
  test("defines 800x600 desktop and 320x544 handheld DIA dimensions", () => {
    expect(PUMPKIN_DIMENSIONS).toEqual({
      desktop: { width: 800, height: 600 },
      handheld: { width: 320, height: 544 },
    });
  });
});

describe("buildPumpkinLua", () => {
  test("desktop mode uses mode 0, software rendering, 800x600, and omits dia", () => {
    const lua = buildPumpkinLua("desktop");
    expect(lua).toContain("mode        = 0,");
    expect(lua).toContain("software    = true,");
    expect(lua).toContain("width       = 800,");
    expect(lua).toContain("height      = 600,");
    expect(lua).not.toContain("dia");
  });

  test("handheld mode uses mode 2, dia = true, software rendering, and 320x544", () => {
    const lua = buildPumpkinLua("handheld");
    expect(lua).toContain("mode        = 2,");
    expect(lua).toContain("dia         = true,");
    expect(lua).toContain("software    = true,");
    expect(lua).toContain("width       = 320,");
    expect(lua).toContain("height      = 544,");
  });
});

describe("sanitizeInstallName", () => {
  test("preserves valid prc and pdb filenames", () => {
    expect(sanitizeInstallName("Vexed.prc")).toBe("Vexed.prc");
    expect(sanitizeInstallName("Classic Levels.pdb")).toBe("Classic Levels.pdb");
  });

  test("strips posix and windows directory traversal segments", () => {
    expect(sanitizeInstallName("../../etc/foo.prc")).toBe("foo.prc");
    expect(sanitizeInstallName("C:\\Users\\Eric\\Downloads\\calc_en.prc")).toBe("calc_en.prc");
    expect(sanitizeInstallName("/Home/Documents/subdir/../Demo.pdb")).toBe("Demo.pdb");
  });

  test("falls back to app.prc for empty or dot-only names", () => {
    expect(sanitizeInstallName("")).toBe("app.prc");
    expect(sanitizeInstallName(".")).toBe("app.prc");
    expect(sanitizeInstallName("..")).toBe("app.prc");
    expect(sanitizeInstallName("///..///")).toBe("app.prc");
  });
});
