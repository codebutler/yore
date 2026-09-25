// Tests for routeByTopSegment — verify each op lands on the right backing by
// top path segment, and that a cross-domain move is rejected.

import { test, expect } from "bun:test";
import { routeByTopSegment } from "./route-backing.ts";
import { type AsyncSyncVfs } from "./vfs-backing.ts";
import { VfsError } from "../../sdk/system/kernel/internal/wasi/sync-vfs.ts";

// A spy backing that records the (op, path) calls routed to it.
function spy(tag: string) {
  const calls: Array<[string, string]> = [];
  const rec = (op: string, p: string) => {
    calls.push([op, p]);
    return tag;
  };
  const backing: AsyncSyncVfs = {
    async stat(p) {
      rec("stat", p);
      return { type: "file", size: 0 };
    },
    async list(p) {
      rec("list", p);
      return [];
    },
    async read(p) {
      rec("read", p);
      return new Uint8Array();
    },
    async write(p) {
      rec("write", p);
      return 0;
    },
    async truncate(p) {
      rec("truncate", p);
    },
    async mkdir(p) {
      rec("mkdir", p);
    },
    async remove(p) {
      rec("remove", p);
    },
    async move(src, dst) {
      calls.push(["move", src + "->" + dst]);
    },
  };
  return { backing, calls };
}

function make() {
  const main = spy("main");
  const local = spy("local");
  const fs = routeByTopSegment({
    main: main.backing,
    local: local.backing,
    localNames: new Set([".local", ".tic80config"]),
  });
  return { fs, main, local };
}

test("user paths route to main; config names route to local", async () => {
  const { fs, main, local } = make();
  await fs.write("/mygame.tic", 0, new Uint8Array([1]));
  await fs.stat("/.tic80config");
  await fs.mkdir("/.local");
  await fs.read("/.local/share/x", 0, 10);
  expect(main.calls).toEqual([["write", "/mygame.tic"]]);
  expect(local.calls).toEqual([
    ["stat", "/.tic80config"],
    ["mkdir", "/.local"],
    ["read", "/.local/share/x"],
  ]);
});

test("both backings receive the same mount-relative path (each applies its own root)", async () => {
  const { fs, local } = make();
  await fs.stat("/.local/share/tic80/config");
  expect(local.calls[0]).toEqual(["stat", "/.local/share/tic80/config"]);
});

test("a same-domain move is delegated", async () => {
  const { fs, main } = make();
  await fs.move("/a.tic", "/b.tic");
  expect(main.calls).toEqual([["move", "/a.tic->/b.tic"]]);
});

test("a cross-domain move (user ↔ config) is rejected with EINVAL", async () => {
  const { fs } = make();
  const err = await fs.move("/a.tic", "/.local/a.tic").catch((e) => e);
  expect(err).toBeInstanceOf(VfsError);
  expect((err as VfsError).code).toBe("EINVAL");
});

test("the root path routes to main (empty top segment)", async () => {
  const { fs, main } = make();
  await fs.list("/");
  expect(main.calls).toEqual([["list", "/"]]);
});
