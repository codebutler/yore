import { describe, expect, test } from "bun:test";
import { hlpBootInput, _resetWinHlp32CacheForTests } from "./hlp-open.ts";

describe("hlpBootInput", () => {
  test("boots winhlp32.exe with the .hlp as a C:\\ sibling and cmdline arg", () => {
    const viewer = new Uint8Array([0x4d, 0x5a]);
    const hlp = new Uint8Array([0x3f, 0x5f, 0x03, 0x00]);
    const companions = [{ relPath: "ftsrch.dll", bytes: new Uint8Array([1]) }];
    const boot = hlpBootInput("mirc.hlp", hlp, viewer, companions);
    expect(boot.name).toBe("winhlp32.exe");
    expect(boot.bytes).toBe(viewer);
    expect(boot.args).toBe("mirc.hlp");
    expect(boot.siblings).toEqual([...companions, { relPath: "mirc.hlp", bytes: hlp }]);
  });

  test("strips a path down to the basename", () => {
    const boot = hlpBootInput(
      "/Home/Documents/foo/bar.HLP",
      new Uint8Array([1]),
      new Uint8Array([2]),
    );
    expect(boot.args).toBe("bar.HLP");
    expect(boot.siblings[0]?.relPath).toBe("bar.HLP");
  });
});

test("reset helper is exported", () => {
  _resetWinHlp32CacheForTests();
  expect(true).toBe(true);
});
