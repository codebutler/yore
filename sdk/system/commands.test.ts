// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createHostCommands, installHostCommands } from "./commands.ts";

const dec = (b) => new TextDecoder().decode(b);

function fakeCtx(argv, cwd) {
  const o = [];
  const e = [];
  return {
    argv,
    cwd,
    stdout: { write: (b) => o.push(dec(b)) },
    stderr: { write: (b) => e.push(dec(b)) },
    out: () => o.join(""),
    err: () => e.join(""),
  };
}

const noDesktop = { open: async () => {}, quit: async () => {} };

describe("createHostCommands", () => {
  test("open routes to the desktop dep with trailing args", async () => {
    const calls = [];
    const m = createHostCommands({
      open: async (t, a, context) => calls.push(["open", t, a, context]),
      quit: async () => {},
    });
    const ctx = fakeCtx(["open", "calc", "extra"]);
    expect(await m.get("open")(ctx)).toBe(0);
    expect(calls).toEqual([["open", "calc", ["extra"], ctx]]);
  });

  test("open without a target prints usage and fails", async () => {
    const m = createHostCommands({ open: async () => {}, quit: async () => {} });
    const ctx = fakeCtx(["open"]);
    expect(await m.get("open")(ctx)).toBe(1);
    expect(ctx.err()).toContain("usage");
  });

  test("open surfaces a desktop error on stderr", async () => {
    const m = createHostCommands({
      open: async () => {
        throw new Error("bogus: not an app");
      },
      quit: async () => {},
    });
    const ctx = fakeCtx(["open", "bogus"]);
    expect(await m.get("open")(ctx)).toBe(1);
    expect(ctx.err()).toContain("not an app");
  });

  test("quit routes to the desktop dep", async () => {
    const calls = [];
    const m = createHostCommands({ open: async () => {}, quit: async (t) => calls.push(t) });
    const ctx = fakeCtx(["quit", "doom"]);
    expect(await m.get("quit")(ctx)).toBe(0);
    expect(calls).toEqual(["doom"]);
  });

  test("quit surfaces a desktop error on stderr", async () => {
    const m = createHostCommands({
      open: async () => {},
      quit: async () => {
        throw new Error("doom: not running");
      },
    });
    const ctx = fakeCtx(["quit", "doom"]);
    expect(await m.get("quit")(ctx)).toBe(1);
    expect(ctx.err()).toContain("not running");
  });
});

describe("mount / umount", () => {
  test("mount with no args lists mounts with policy + removable flags", async () => {
    const m = createHostCommands({
      ...noDesktop,
      listMounts: async () => [
        { path: "/Home", backend: "userFS", writable: "yes", removable: false },
        { path: "/Apps", backend: "staticFS", writable: "no", removable: false },
        { path: "/Neighbors", backend: "netFS", writable: "partial", removable: false },
        { path: "/Host Folder", backend: "hostFS", writable: "yes", removable: true },
      ],
    });
    const ctx = fakeCtx(["mount"]);
    expect(await m.get("mount")(ctx)).toBe(0);
    expect(ctx.out()).toBe(
      "userFS on /Home (rw)\n" +
        "staticFS on /Apps (ro)\n" +
        "netFS on /Neighbors (rw, partial)\n" +
        "hostFS on /Host Folder (rw, removable)\n",
    );
  });

  test("mount <path> resolves against cwd and hands off to the mounter dispatch", async () => {
    const calls = [];
    const m = createHostCommands({
      ...noDesktop,
      mountType: async () => undefined, // not a device type → path form
      mountPath: async (p) => {
        calls.push(p);
        return "/Sample Disc";
      },
    });
    const ctx = fakeCtx(["mount", "discs/sample.iso"], "/Home");
    expect(await m.get("mount")(ctx)).toBe(0);
    expect(calls).toEqual(["/Home/discs/sample.iso"]);
    expect(ctx.out()).toBe("mounted on /Sample Disc\n");
  });

  test("mount <type> dispatches device-style mounters by name, reports cancel", async () => {
    let result = "/Host Folder";
    const m = createHostCommands({
      ...noDesktop,
      mountType: async (t) => (t === "host" ? result : undefined),
      mountPath: async () => {
        throw new Error("should not fall through to the path form");
      },
    });
    const ok = fakeCtx(["mount", "host"]);
    expect(await m.get("mount")(ok)).toBe(0);
    expect(ok.out()).toBe("mounted on /Host Folder\n");
    result = null;
    const cancelled = fakeCtx(["mount", "host"]);
    expect(await m.get("mount")(cancelled)).toBe(1);
    expect(cancelled.err()).toContain("cancelled");
  });

  test("mount surfaces dispatch errors and generates usage from the catalog", async () => {
    const m = createHostCommands({
      ...noDesktop,
      listMounters: async () => [
        { type: "iso", argForm: "<file.iso>", summary: "mount a disc image", isDevice: false },
        { type: "zip", argForm: "<file.zip>", summary: "mount an archive", isDevice: false },
      ],
      mountType: async () => undefined,
      mountPath: async () => {
        throw new Error("/Home/x.iso: no such file");
      },
    });
    const bad = fakeCtx(["mount", "x.iso"], "/Home");
    expect(await m.get("mount")(bad)).toBe(1);
    expect(bad.err()).toContain("no such file");
    // Usage names every catalog entry — including ones this command has
    // never heard of — because it's generated, not hard-coded.
    const usage = fakeCtx(["mount", "-h"]);
    expect(await m.get("mount")(usage)).toBe(1);
    expect(usage.err()).toContain("list mounted volumes");
    expect(usage.err()).toContain("mount <file.iso>");
    expect(usage.err()).toContain("mount an archive");
  });

  test("umount ejects silently, errors on non-volumes, prints usage without an arg", async () => {
    const calls = [];
    let ejectable = true;
    const m = createHostCommands({
      ...noDesktop,
      unmount: async (p) => {
        calls.push(p);
        return ejectable;
      },
    });
    const ok = fakeCtx(["umount", "/Host Folder"]);
    expect(await m.get("umount")(ok)).toBe(0);
    expect(ok.out()).toBe("");
    expect(calls).toEqual(["/Host Folder"]);
    ejectable = false;
    const nope = fakeCtx(["umount", "/Home"]);
    expect(await m.get("umount")(nope)).toBe(1);
    expect(nope.err()).toContain("not a removable volume");
    const usage = fakeCtx(["umount"]);
    expect(await m.get("umount")(usage)).toBe(1);
    expect(usage.err()).toContain("usage");
  });
});

describe("installHostCommands", () => {
  test("registers every command as a kernel builtin and returns the names", () => {
    const registered = new Map();
    const kernel = { register: (n, fn) => registered.set(n, fn) };
    const names = installHostCommands(kernel, noDesktop);
    expect(names.sort()).toEqual(["mount", "open", "quit", "umount"]);
    expect([...registered.keys()].sort()).toEqual(["mount", "open", "quit", "umount"]);
  });
});
