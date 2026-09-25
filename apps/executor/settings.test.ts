import { describe, expect, test, beforeEach } from "bun:test";
import {
  DEFAULT_PREFS,
  executorBootArgs,
  executorDecorations,
  executorPrefs,
  setExecutorDecorations,
  setExecutorPrefs,
  type ExecutorPrefs,
} from "./settings.ts";

// settings.ts reads globalThis.localStorage via a structural cast. Bun has
// no DOM storage by default — install a tiny in-memory stand-in so each
// test starts clean and doesn't leak into the next.
function installMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
    removeItem(k: string) {
      store.delete(k);
    },
    key() {
      return null;
    },
  };
  return store;
}

beforeEach(() => {
  installMemoryStorage();
});

describe("executor decorations", () => {
  test("defaults to frameless", () => {
    expect(executorDecorations()).toBe("frameless");
  });

  test("round-trips framed", () => {
    setExecutorDecorations("framed");
    expect(executorDecorations()).toBe("framed");
    setExecutorDecorations("frameless");
    expect(executorDecorations()).toBe("frameless");
  });
});

describe("executorPrefs", () => {
  test("defaults match DEFAULT_PREFS", () => {
    expect(executorPrefs()).toEqual(DEFAULT_PREFS);
  });

  test("patches merge and persist", () => {
    setExecutorPrefs({ appearance: "windows", system: "7.5.3", applzone: "4M" });
    expect(executorPrefs()).toMatchObject({
      appearance: "windows",
      system: "7.5.3",
      applzone: "4M",
      sound: true,
      stickyMenus: false,
    });
  });

  test("rejects malformed system / applzone / refresh", () => {
    setExecutorPrefs({
      system: "nope",
      applzone: "lots",
      refresh: -1,
    } as Partial<ExecutorPrefs>);
    const p = executorPrefs();
    expect(p.system).toBe(DEFAULT_PREFS.system);
    expect(p.applzone).toBeNull();
    expect(p.refresh).toBeNull();
  });

  test("sound defaults on; sticky defaults off", () => {
    setExecutorPrefs({ sound: false, stickyMenus: true, refresh: 10 });
    expect(executorPrefs()).toMatchObject({
      sound: false,
      stickyMenus: true,
      refresh: 10,
    });
  });

  test("screen depth defaults to auto and round-trips 1/32", () => {
    expect(executorPrefs().bpp).toBe("auto");
    setExecutorPrefs({ bpp: "1" });
    expect(executorPrefs().bpp).toBe("1");
    setExecutorPrefs({ bpp: "32" });
    expect(executorPrefs().bpp).toBe("32");
  });

  test("rejects malformed screen depth", () => {
    setExecutorPrefs({ bpp: "8" } as unknown as Partial<ExecutorPrefs>);
    expect(executorPrefs().bpp).toBe("auto");
  });
});

describe("executorBootArgs", () => {
  test("default prefs emit appearance + system only", () => {
    expect(executorBootArgs(DEFAULT_PREFS)).toEqual(["--appearance", "mac", "--system", "7.0.0"]);
  });

  test("platinum appearance maps to --appearance platinum", () => {
    expect(executorBootArgs({ ...DEFAULT_PREFS, appearance: "platinum" })).toEqual([
      "--appearance",
      "platinum",
      "--system",
      "7.0.0",
    ]);
  });

  test("full shortlist maps to CLI flags", () => {
    const prefs: ExecutorPrefs = {
      appearance: "windows",
      system: "6.0.7",
      applzone: "4M",
      refresh: 10,
      stickyMenus: true,
      sound: false,
    };
    expect(executorBootArgs(prefs)).toEqual([
      "--appearance",
      "windows",
      "--system",
      "6.0.7",
      "--applzone",
      "4M",
      "--refresh",
      "10",
      "--sticky",
      "--nosound",
    ]);
  });

  test("omits applzone/refresh/sticky/nosound when at defaults", () => {
    expect(
      executorBootArgs({
        ...DEFAULT_PREFS,
        appearance: "windows",
      }),
    ).toEqual(["--appearance", "windows", "--system", "7.0.0"]);
  });
});
