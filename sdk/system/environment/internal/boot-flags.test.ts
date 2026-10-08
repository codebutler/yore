import { describe, expect, test } from "bun:test";
import {
  desktopRendererChoice,
  saverIdleSuppressed,
  saverOptedOut,
  welcomeSuppressed,
} from "./boot-flags.ts";

const empty = { search: "", storage: { getItem: () => null }, webdriver: false };

describe("welcomeSuppressed", () => {
  test("off by default in a normal browser", () => {
    expect(welcomeSuppressed(empty)).toBe(false);
  });

  test("?welcome=0 suppresses", () => {
    expect(welcomeSuppressed({ ...empty, search: "?welcome=0" })).toBe(true);
  });

  test("?welcome=0 wins over ?welcome=1 earlier in the query", () => {
    expect(welcomeSuppressed({ ...empty, search: "?welcome=1&welcome=0" })).toBe(true);
  });

  test("yore.welcome.disabled=1 suppresses", () => {
    expect(
      welcomeSuppressed({
        ...empty,
        storage: { getItem: (k) => (k === "yore.welcome.disabled" ? "1" : null) },
      }),
    ).toBe(true);
  });

  test("legacy yore.tips.disabled=1 suppresses", () => {
    expect(
      welcomeSuppressed({
        ...empty,
        storage: { getItem: (k) => (k === "yore.tips.disabled" ? "1" : null) },
      }),
    ).toBe(true);
  });

  test("webdriver auto-suppresses", () => {
    expect(welcomeSuppressed({ ...empty, webdriver: true })).toBe(true);
  });

  test("?welcome=1 re-enables under webdriver", () => {
    expect(welcomeSuppressed({ ...empty, search: "?welcome=1", webdriver: true })).toBe(false);
  });

  test("yore.welcome.force=1 re-enables under webdriver", () => {
    expect(
      welcomeSuppressed({
        ...empty,
        webdriver: true,
        storage: { getItem: (k) => (k === "yore.welcome.force" ? "1" : null) },
      }),
    ).toBe(false);
  });

  test("?welcome=0 still wins under webdriver even with ?welcome=1", () => {
    expect(welcomeSuppressed({ ...empty, search: "?welcome=1&welcome=0", webdriver: true })).toBe(
      true,
    );
  });

  test("?welcome=0 wins over yore.welcome.force", () => {
    expect(
      welcomeSuppressed({
        search: "?welcome=0",
        webdriver: true,
        storage: { getItem: (k) => (k === "yore.welcome.force" ? "1" : null) },
      }),
    ).toBe(true);
  });
});

describe("saverOptedOut", () => {
  test("off by default", () => {
    expect(saverOptedOut(empty)).toBe(false);
  });

  test("?saver=0 opts out", () => {
    expect(saverOptedOut({ ...empty, search: "?saver=0" })).toBe(true);
  });

  test("?saver=0 wins over ?saver=1 earlier in the query", () => {
    expect(saverOptedOut({ ...empty, search: "?saver=1&saver=0" })).toBe(true);
  });

  test("yore.saver.disabled=1 opts out", () => {
    expect(
      saverOptedOut({
        ...empty,
        storage: { getItem: (k) => (k === "yore.saver.disabled" ? "1" : null) },
      }),
    ).toBe(true);
  });

  test("webdriver alone does not opt out (preview/lock still work)", () => {
    expect(saverOptedOut({ ...empty, webdriver: true })).toBe(false);
  });
});

describe("saverIdleSuppressed", () => {
  test("off by default in a normal browser", () => {
    expect(saverIdleSuppressed(empty)).toBe(false);
  });

  test("?saver=0 suppresses idle", () => {
    expect(saverIdleSuppressed({ ...empty, search: "?saver=0" })).toBe(true);
  });

  test("webdriver auto-suppresses idle", () => {
    expect(saverIdleSuppressed({ ...empty, webdriver: true })).toBe(true);
  });

  test("?saver=1 re-enables idle under webdriver", () => {
    expect(saverIdleSuppressed({ ...empty, search: "?saver=1", webdriver: true })).toBe(false);
  });

  test("yore.saver.forceIdle=1 re-enables idle under webdriver", () => {
    expect(
      saverIdleSuppressed({
        ...empty,
        webdriver: true,
        storage: { getItem: (k) => (k === "yore.saver.forceIdle" ? "1" : null) },
      }),
    ).toBe(false);
  });

  test("?saver=0 wins over ?saver=1 under webdriver", () => {
    expect(saverIdleSuppressed({ ...empty, search: "?saver=1&saver=0", webdriver: true })).toBe(
      true,
    );
  });

  test("yore.saver.disabled wins over forceIdle", () => {
    expect(
      saverIdleSuppressed({
        ...empty,
        webdriver: true,
        storage: {
          getItem: (k) =>
            k === "yore.saver.disabled" || k === "yore.saver.forceIdle" ? "1" : null,
        },
      }),
    ).toBe(true);
  });
});

describe("desktopRendererChoice", () => {
  test("the DOM renderer by default", () => {
    expect(desktopRendererChoice(empty)).toBe("dom");
  });

  test("?renderer=skia selects the canvas desktop", () => {
    expect(desktopRendererChoice({ ...empty, search: "?user=Eric&renderer=skia" })).toBe("skia");
  });

  test("any other value stays on the DOM renderer", () => {
    expect(desktopRendererChoice({ ...empty, search: "?renderer=webgl" })).toBe("dom");
  });
});
