import { promiseFrom } from "../../sdk/std/promise.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startNativeDesktop, createNativeStorage } from "./desktop.ts";

// Runs the packaged desktop itself, including a Wren app and a native worker.
// Temporary user data never touches the person's normal profile.
/** @param {string} contents @param {string} repository @param {string|undefined} output @param {string} [resizeHelper] */
export async function smokePackagedDesktop(contents, repository, output, resizeHelper) {
  assert.ok(output, "--smoke-test requires an output directory");
  output = resolve(output);
  await mkdir(output, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), "yore-packaged-smoke-"));
  let desktop;
  try {
    const storage = createNativeStorage(profile);
    storage.local.set("yore.saver.disabled", "1");
    storage.local.set("yore.welcome.disabled", "1");
    storage.dispose();
    console.log("[package-smoke] starting desktop");
    desktop = await startNativeDesktop({
      repository,
      profile,
      bootUser: "Package Test",
      library: join(contents, "Resources/native/libyore-skia.dylib"),
      rtcLibrary: join(contents, "Resources/native/libyore-rtc.dylib"),
      headless: resizeHelper ? undefined : { scale: 1 },
      osPreferences: { dark: false, reducedMotion: true },
    });
    await desktop.ready;
    console.log("[package-smoke] opening Calc");
    await desktop.owner.runtime.openApp("calc");
    const { appWindows } = await import("../../sdk/system/apps.ts");
    const deadline = performance.now() + 20_000;
    while (appWindows("calc").length === 0) {
      assert.ok(performance.now() < deadline, "Calc did not create its window");
      await Bun.sleep(50);
    }
    console.log("[package-smoke] Calc window ready");
    await Bun.sleep(500);
    if (resizeHelper) {
      const { dlopen } = await import("bun:ffi");
      const helper = dlopen(resolve(resizeHelper), {
        resizeWindow: { args: ["i32", "i32", "i32"], returns: "void" },
        zoomWindow: { args: ["i32"], returns: "void" },
      });
      try {
        const window = desktop.renderer.window;
        const id = window.windowInfo().id;
        for (let i = 0; i < 24; i++) {
          const before = window.poll().submitted;
          if (i < 20) helper.symbols.resizeWindow(id, 800 + (i % 7) * 53, 600 + (i % 5) * 37);
          else helper.symbols.zoomWindow(id);
          await Bun.sleep(600);
          assert.ok(desktop.active, `Desktop stopped during resize ${String(i)}`);
          assert.ok(window.poll().submitted > before, `No fresh frame after resize ${String(i)}`);
        }
        console.log(
          "[package-smoke] survived 20 animated resizes and 4 maximize/restore transitions",
        );
      } finally {
        helper.close();
      }
    }
    await writeFile(join(output, "desktop.png"), desktop.renderer.screenshot());
    const { createPdfKitEngine } = await import("../../sdk/platform/native/pdfkit/engine.ts");
    console.log("[package-smoke] starting PDF worker");
    const pdf = createPdfKitEngine(join(contents, "Resources/native/libyore-skia.dylib"));
    try {
      const document = await pdf.engine.open(
        new Uint8Array(await readFile(join(repository, "documents/welcome.pdf"))),
        { password: () => promiseFrom(() => null) },
      );
      console.log("[package-smoke] parsed PDF");
      assert.ok(document.pageSizes.length > 0, "Packaged PDF worker must parse a page");
      document.close();
    } finally {
      console.log("[package-smoke] disposing PDF worker");
      await pdf.dispose();
    }
    console.log("Packaged native desktop ready; screenshot saved.");
  } finally {
    try {
      console.log("[package-smoke] disposing desktop");
      await desktop?.dispose();
      console.log("[package-smoke] disposed");
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
}
