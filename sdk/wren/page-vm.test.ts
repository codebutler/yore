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

test("what a visitor sent and the page prints is text, whatever it holds, and never stored", async () => {
  registerPageVmFactory(timedPageVm());
  const overlay = new Map<string, unknown>();
  // How Store.set once left the page (#3013), and how it does now.
  const sent = "\u001eS\u001fproof\u001fmine\u001e 5:proofmine";
  const page = `<?= Req.query("q") ?>|<?wren
Store.set("a:é\u{1d11e}", "x:1")
Store.set("hits", 1)
Store.set("hits", 2)
?><?= Store.get("hits") ?>`;
  const context = { query: { q: sent }, preview: true, storeOverlay: overlay };
  expect(await renderPage(page, context)).toBe(`${sent}|2`);
  expect([...overlay]).toEqual([
    ["a:é\u{1d11e}", "x:1"],
    ["hits", 2],
  ]);
}, 20_000);

test("half a character that a visitor sends moves nothing from the key to the value", async () => {
  registerPageVmFactory(timedPageVm());
  const overlay = new Map<string, unknown>();
  await renderPage('<?wren Store.set("n/" + Req.query("name") + "/end", "VALUE") ?>', {
    query: { name: "x\ud800y" },
    preview: true,
    storeOverlay: overlay,
  });
  expect([...overlay]).toEqual([["n/x\ufffdy/end", "VALUE"]]);
}, 20_000);

test("a page is made from a full store: one long value, or very many", async () => {
  registerPageVmFactory(timedPageVm());
  const page = '<?= Store.get("k0").count ?> <?= Store.get("last") ?>';
  const long = new Map<string, unknown>([
    ["k0", "%é".repeat(450_000)],
    ["last", "here"],
  ]);
  expect(await renderPage(page, { preview: true, storeOverlay: long })).toBe("900000 here");
  const many = new Map<string, unknown>();
  for (let i = 0; i < 70_000; i++) many.set(`k${String(i)}`, `v${String(i)}`);
  many.set("last", "here");
  expect(await renderPage(page, { preview: true, storeOverlay: many })).toBe("2 here");
}, 30_000);

test("a page's script has no way to a file", async () => {
  let shown = "";
  const errors: string[] = [];
  const vm = await timedPageVm(
    createVM,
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
