import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "Viewer opens and paints a PDF through the native PDFKit engine",
  async () => {
    const journey = await startPageJourney(
      required(library, "scripts/native/viewer-pdf-gpu.test.ts:11"),
      "viewer-pdf-gpu",
    );
    try {
      const path = "/Home/Documents/welcome.pdf";
      const bytes = readFileSync(new URL("../../documents/welcome.pdf", import.meta.url));
      await journey.files.writeBlob(path, bytes, { mime: "application/pdf" });
      const viewer = await (await import("../../sdk/system/apps.ts")).loadAppModule("viewer");
      if (!viewer.openFile) throw new Error("Viewer openFile handler is absent");
      await viewer.openFile({ path });
      await journey.until(
        "Viewer page count",
        () => !!journey.find((content) => content.text === "of 2"),
      );
      await journey.until(
        "Viewer page status",
        () => !!journey.find((content) => content.text === "Page 1 of 2"),
      );
      expect(journey.find((content) => content.text === "Page 1 of 2")).not.toBeNull();
      await Bun.sleep(900); // let the window's opening effect reach the presented frame
      const screenshot = journey.desktop.renderer.screenshot();
      expect(screenshot.byteLength).toBeGreaterThan(1000);
      if (process.env.YORE_NATIVE_VIEWER_PDF_SCREENSHOT)
        await Bun.write(process.env.YORE_NATIVE_VIEWER_PDF_SCREENSHOT, screenshot);
    } finally {
      await journey.dispose();
    }
  },
  30_000,
);
