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
