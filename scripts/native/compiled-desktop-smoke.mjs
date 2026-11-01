import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startNativeDesktop, createNativeStorage } from "./desktop.ts";

// Runs the packaged desktop itself, including a Wren app and a native worker.
// Temporary user data never touches the person's normal profile.
export async function smokePackagedDesktop(contents, repository, output) {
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
      headless: { scale: 1 },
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
    await writeFile(join(output, "desktop.png"), desktop.renderer.screenshot());
    const { createPdfKitEngine } = await import("../../sdk/platform/native/pdfkit/engine.ts");
    console.log("[package-smoke] starting PDF worker");
    const pdf = createPdfKitEngine(join(contents, "Resources/native/libyore-skia.dylib"));
    try {
      const document = await pdf.engine.open(
        new Uint8Array(await readFile(join(repository, "documents/welcome.pdf"))),
        { password: async () => null },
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
