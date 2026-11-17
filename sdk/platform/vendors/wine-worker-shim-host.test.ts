import { expect, test } from "bun:test";

// Isolate the intentional worker-global installation from the test process.
test("Wine compatibility globals preserve storage, coercion and timer behavior", async () => {
  const moduleUrl = new URL("./wine-worker-shim-host.ts", import.meta.url).href;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { strict as assert } from "node:assert";
    import { installWineWorkerShim } from ${JSON.stringify(moduleUrl)};
    const changes = [], opened = [], fonts = { ready: Promise.resolve() };
    class Audio { constructor(options) { this.options = options; } }
    Object.assign(globalThis, { fonts });
    installWineWorkerShim({ storageSeed: { old: "value" },
      onStorageSet: (...args) => changes.push(args), onOpenUrl: value => opened.push(value),
      audioContextClass: Audio });
    assert.equal(window, globalThis);
    assert.equal(document.fonts, fonts);
    assert.equal(localStorage.getItem("old"), "value");
    assert.equal(localStorage.getItem("missing"), null);
    let conversions = 0;
    localStorage.setItem("new", { toString() { conversions++; return "text"; } });
    assert.equal(conversions, 1);
    assert.equal(localStorage.new, "text");
    localStorage.removeItem("old");
    assert.deepEqual(changes, [["new", "text"], ["old", null]]);
    assert.deepEqual(Object.keys(localStorage), ["new"]);
    assert.equal(open({ toString() { return "https://example.invalid/"; } }), null);
    assert.deepEqual(opened, ["https://example.invalid/"]);
    assert.equal(new AudioContext({ sampleRate: 48000 }).options.sampleRate, 48000);
    const element = document.createElement("a"); element.click(); element.remove();
    assert.equal(document.getSelection(), null);
    let cancelled = false;
    cancelAnimationFrame(requestAnimationFrame(() => { cancelled = true; }));
    const time = await new Promise(resolve => requestAnimationFrame(resolve));
    assert.equal(typeof time, "number"); assert.equal(cancelled, false);
  `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
});
