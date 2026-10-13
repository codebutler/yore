import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
import { describe, expect, test, beforeEach, afterAll } from "bun:test";
import {
  accentId,
  setAccent,
  parseAccentId,
  accentList,
  DEFAULT_ACCENT,
  ACCENT_SWATCHES,
} from "./accent-prefs.ts";

describe("accent-prefs", () => {
  const release = bindTestStorage(new Map());
  afterAll(release);
  beforeEach(() => {
    setAccent(DEFAULT_ACCENT);
  });

  test("defaults to blue", () => {
    expect(accentId()).toBe("blue");
    expect(DEFAULT_ACCENT).toBe("blue");
  });

  test("setAccent reads back", () => {
    expect(setAccent("purple")).toBe("purple");
    expect(accentId()).toBe("purple");
  });

  test("unknown id falls back to blue", () => {
    expect(parseAccentId("nope")).toBe("blue");
    expect(setAccent("not-a-color")).toBe("blue");
    expect(accentId()).toBe("blue");
  });

  test("empty / null parse as blue", () => {
    expect(parseAccentId(null)).toBe("blue");
    expect(parseAccentId("")).toBe("blue");
    expect(parseAccentId(undefined)).toBe("blue");
  });

  test("every swatch id round-trips", () => {
    for (const { id } of ACCENT_SWATCHES) {
      expect(setAccent(id)).toBe(id);
      expect(accentId()).toBe(id);
    }
  });

  test("list covers the picker ids", () => {
    const ids = accentList().map((s) => s.id);
    expect(ids).toEqual(ACCENT_SWATCHES.map((s) => s.id));
    expect(ids).toContain("blue");
    expect(ids).not.toContain("multicolor");
  });

  test("retired multicolor id falls back to blue", () => {
    expect(parseAccentId("multicolor")).toBe("blue");
    expect(setAccent("multicolor")).toBe("blue");
    expect(accentId()).toBe("blue");
  });
});
