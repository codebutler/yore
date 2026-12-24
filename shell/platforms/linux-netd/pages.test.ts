import { expect, test } from "bun:test";
import type { createVM, WrenVM } from "../../../sdk/wren/index.ts";
import { timedPageVm } from "./pages.ts";

const page = { write() {}, methods: {}, onError() {} };

/** A script machine whose script runs until it is disposed. */
function busy() {
  let disposed = 0;
  let end = () => {};
  const create = (() =>
    Promise.resolve({
      interpret: () =>
        new Promise((_, reject) => {
          end = () => {
            reject(new Error("wren: VM disposed"));
          };
        }),
      dispose() {
        disposed++;
        end();
        return Promise.resolve();
      },
    } as unknown as WrenVM)) as unknown as typeof createVM;
  return { create, disposed: () => disposed };
}

test("a page that takes too long is ended, and says so", async () => {
  const { create, disposed } = busy();
  const vm = await timedPageVm(create, 20)(page);
  expect(vm.interpret("while (true) {}")).rejects.toThrow("longer than 0.02 seconds");
  await Bun.sleep(60);
  expect(disposed()).toBe(1);
});

test("one that is done is not ended again", async () => {
  const { create, disposed } = busy();
  const vm = await timedPageVm(create, 20)(page);
  await vm.dispose();
  await Bun.sleep(60);
  expect(disposed()).toBe(1);
});

test("a page's script has no way to a file", async () => {
  const { createVM: real } = await import("../../../sdk/wren/index.ts");
  let shown = "";
  const errors: string[] = [];
  const vm = await timedPageVm(
    real,
    20_000,
  )({
    write: (text) => {
      shown += text;
    },
    methods: {},
    onError: (_type, _module, _line, message) => {
      errors.push(message);
    },
  });
  try {
    await vm.interpret('import "system/files" for Files\nSystem.write(Files.home)');
    // Nor by the names the library's own calls go by.
    await vm.interpret('System.write(Host.call("system/files.Files.readText", "{}"))');
    await vm.interpret('System.write(LocalHost_.local("system/files.Files.readText", "/"))');
  } finally {
    await vm.dispose();
  }
  expect(shown).toBe("");
  expect(errors.join()).toContain("Could not load module 'system/files'");
}, 30_000);
