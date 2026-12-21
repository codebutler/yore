import { describe, expect, test } from "bun:test";
import { isBrowserCoarsePointer, targetOwnsTouch } from "./browser-mobile-host.ts";

function fakeView(options: {
  coarse?: boolean;
  anyCoarse?: boolean;
  search?: string;
  mobileMode?: string | null;
  htmlMobile?: boolean;
}): Partial<Window> {
  return {
    matchMedia: (query: string) =>
      ({
        matches:
          (query === "(pointer: coarse)" && Boolean(options.coarse)) ||
          (query === "(any-pointer: coarse)" && Boolean(options.anyCoarse)),
      }) as MediaQueryList,
    location: { search: options.search ?? "" } as Location,
    localStorage: {
      getItem: (key: string) => (key === "mobileMode" ? (options.mobileMode ?? null) : null),
    } as Storage,
    document: {
      documentElement: {
        classList: {
          contains: (name: string) => name === "mobile" && Boolean(options.htmlMobile),
        },
      },
    } as unknown as Document,
  };
}

describe("isBrowserCoarsePointer", () => {
  test("returns false for desktop fine pointer without overrides", () => {
    expect(isBrowserCoarsePointer(fakeView({}))).toBe(false);
  });

  test("returns true for primary coarse pointer and hybrid tablet any-pointer coarse", () => {
    expect(isBrowserCoarsePointer(fakeView({ coarse: true }))).toBe(true);
    expect(isBrowserCoarsePointer(fakeView({ anyCoarse: true }))).toBe(true);
  });

  test("respects ?mobile=1, localStorage.mobileMode, and html.mobile overrides", () => {
    expect(isBrowserCoarsePointer(fakeView({ search: "?mobile=1" }))).toBe(true);
    expect(isBrowserCoarsePointer(fakeView({ mobileMode: "1" }))).toBe(true);
    expect(isBrowserCoarsePointer(fakeView({ htmlMobile: true }))).toBe(true);
    expect(
      isBrowserCoarsePointer(fakeView({ search: "?mobile=0", mobileMode: "1", htmlMobile: true })),
    ).toBe(false);
  });

  test("keeps hardware coarse pointer active even when ?mobile=0 disables phone layout", () => {
    expect(isBrowserCoarsePointer(fakeView({ anyCoarse: true, search: "?mobile=0" }))).toBe(true);
  });
});

describe("targetOwnsTouch", () => {
  test("detects inline touch-action: none along composedPath including shadow descendants", () => {
    const inner = { nodeType: 1, style: { touchAction: "none" } };
    const host = { nodeType: 1, style: { touchAction: "" } };
    const event = {
      target: host,
      composedPath: () => [inner, host],
    } as unknown as Event;
    expect(targetOwnsTouch(event)).toBe(true);
  });

  test("detects computed touch-action: none from ownerDocument defaultView", () => {
    const canvas = {
      nodeType: 1,
      style: { touchAction: "" },
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({ touchAction: "none" }),
        },
      },
    };
    const event = {
      target: canvas,
      composedPath: () => [canvas],
    } as unknown as Event;
    expect(targetOwnsTouch(event)).toBe(true);
  });

  test("returns false when no element on the path opts into owning touch", () => {
    const body = {
      nodeType: 1,
      style: { touchAction: "manipulation" },
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({ touchAction: "manipulation" }),
        },
      },
    };
    const event = {
      target: body,
      composedPath: () => [body],
    } as unknown as Event;
    expect(targetOwnsTouch(event)).toBe(false);
  });
});
