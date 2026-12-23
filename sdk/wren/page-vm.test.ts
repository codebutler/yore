import { afterAll, expect, test } from "bun:test";
import { registerPageVmFactory, renderPage } from "../system/web/render.ts";
import { createVM, type WrenVM } from "./index.ts";
import { timedPageVm } from "./page-vm.ts";

afterAll(() => {
  registerPageVmFactory(timedPageVm());
});

/** A VM whose script runs until it is disposed. */
function busy() {
  let disposed = 0;
  let end = () => {};
  let write: (text: string) => void = () => {};
  const create = ((options: { write: typeof write }) => {
    write = options.write;
    return Promise.resolve({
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
    } as unknown as WrenVM);
  }) as unknown as typeof createVM;
  return {
    create,
    disposed: () => disposed,
    write: (text: string) => {
      write(text);
    },
  };
}
const page = { write() {}, methods: {}, onError() {} };

test("a page that is done is not ended again", async () => {
  const { create, disposed } = busy();
  const vm = await timedPageVm(create, 20)(page);
  await vm.dispose();
  await Bun.sleep(60);
  expect(disposed()).toBe(1);
});

test("a page that writes without end is ended, and says so", async () => {
  const { create, disposed, write } = busy();
  let kept = 0;
  const vm = await timedPageVm(create)({ ...page, write: (text) => (kept += text.length) });
  const running = vm.interpret("while (true) System.print(1)").catch(String);
  const line = "x".repeat(1024 * 1024);
  for (let i = 0; i < 10; i++) write(line);
  expect(await running).toBe("Error: It writes too much");
  expect([kept, disposed()]).toEqual([4 * line.length, 1]);
});

test("a looping page is ended while its host goes on, and the next page is made", async () => {
  registerPageVmFactory(timedPageVm(createVM, 400));
  const overlay = new Map<string, unknown>();
  let beats = 0;
  const beat = setInterval(() => beats++, 10);
  try {
    const looping = renderPage('<?wren Store.set("n", 1) ?>a<?wren while (true) {} ?>b', {
      preview: true,
      storeOverlay: overlay,
    });
    expect(await looping.catch(String)).toBe("Error: It took longer than 0.4 seconds");
    expect(beats).toBeGreaterThan(3);
    // What it stored goes with it.
    expect(overlay.size).toBe(0);
  } finally {
    clearInterval(beat);
  }
  registerPageVmFactory(timedPageVm());
  expect(await renderPage("<?= 1 + 1 ?> <?= Req.path ?>", { path: "/a", preview: true })).toBe(
    "2 /a",
  );
}, 20_000);
