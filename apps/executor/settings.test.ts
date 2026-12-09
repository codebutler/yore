import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { beforeEach as beforeStorageTest, afterEach as afterStorageTest } from "bun:test";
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

const store = new Map<string, string>();
let releaseStorage = () => {};
beforeStorageTest(() => {
  releaseStorage = bindTestStorage(store);
});
afterStorageTest(() => {
  releaseStorage();
});

beforeEach(() => {
  store.clear();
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
  test("appearance defaults to platinum and round-trips mac/windows/platinum", () => {
    expect(executorPrefs().appearance).toBe("platinum");
    setExecutorPrefs({ appearance: "mac" });
    expect(executorPrefs().appearance).toBe("mac");
    setExecutorPrefs({ appearance: "windows" });
    expect(executorPrefs().appearance).toBe("windows");
    setExecutorPrefs({ appearance: "platinum" });
    expect(executorPrefs().appearance).toBe("platinum");
  });

  test("rejects malformed appearance", () => {
    setExecutorPrefs({ appearance: "aqua" } as unknown as Partial<ExecutorPrefs>);
    expect(executorPrefs().appearance).toBe("platinum");
  });
});

describe("executorBootArgs", () => {
  test("default prefs emit platinum appearance + system only", () => {
    expect(executorBootArgs(DEFAULT_PREFS)).toEqual([
      "--appearance",
      "platinum",
      "--system",
      "7.0.0",
    ]);
  });

  test("mac appearance maps to --appearance mac", () => {
    expect(executorBootArgs({ ...DEFAULT_PREFS, appearance: "mac" })).toEqual([
      "--appearance",
      "mac",
      "--system",
      "7.0.0",
    ]);
  });

  test("full shortlist maps to CLI flags", () => {
    const prefs: ExecutorPrefs = {
      appearance: "windows",
      bpp: "auto",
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
