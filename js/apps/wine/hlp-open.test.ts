import { describe, expect, test } from "bun:test";
import { hlpBootInput, _resetHlpViewCacheForTests } from "./hlp-open.ts";

describe("hlpBootInput", () => {
  test("boots hlpview.exe with the .hlp as a C:\\ sibling and cmdline arg", () => {
    const stub = new Uint8Array([0x4d, 0x5a]);
    const hlp = new Uint8Array([0x3f, 0x5f, 0x03, 0x00]);
    const boot = hlpBootInput("mirc.hlp", hlp, stub);
    expect(boot.name).toBe("hlpview.exe");
    expect(boot.bytes).toBe(stub);
    expect(boot.args).toBe("mirc.hlp");
    expect(boot.siblings).toEqual([{ relPath: "mirc.hlp", bytes: hlp }]);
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

// Keep the cache helper referenced so a rename doesn't silently rot.
test("reset helper is exported", () => {
  _resetHlpViewCacheForTests();
  expect(true).toBe(true);
});
