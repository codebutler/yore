import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GUI, startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpu(
  "Viewer paints, searches and unlocks a PDF through the PDFium engine",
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

      // Find reads PDFium's page text: ⌘F focuses the field, Enter searches.
      journey.focusWindow();
      journey.key("f", GUI);
      await Bun.sleep(300);
      journey.text(0x303, "page");
      await Bun.sleep(200);
      journey.key("Enter");
      await journey.until(
        "Find results",
        () => !!journey.find((content) => content.text === "9 matches"),
      );

      // A password-protected document asks, refuses a wrong answer, then opens.
      const locked = "/Home/Documents/Locked.pdf";
      const lockedBytes = readFileSync(
        new URL("../../test-fixtures/pdf/locked-welcome.pdf", import.meta.url),
      );
      await journey.files.writeBlob(locked, lockedBytes, { mime: "application/pdf" });
      await viewer.openFile({ path: locked });
      await journey.until(
        "the password prompt",
        () => !!journey.find((content) => !!content.text?.includes("password-protected")),
      );
      journey.focusWindow();
      journey.text(0x303, "wrong");
      await Bun.sleep(200);
      journey.key("Enter");
      await journey.until(
        "the retry prompt",
        () => !!journey.find((content) => !!content.text?.startsWith("Incorrect password")),
      );
      journey.focusWindow();
      journey.text(0x303, "secret");
      await Bun.sleep(200);
      journey.key("Enter");
      // Both windows now read "Page 1 of 2": the second is the unlocked one.
      const pageOneOfTwo = () => {
        let count = 0;
        for (const tree of journey.trees())
          tree.scene.walk((node) => {
            if (node.state.content.text === "Page 1 of 2") count++;
          });
        return count;
      };
      await journey.until("the unlocked document", () => pageOneOfTwo() === 2);
    } finally {
      await journey.dispose();
    }
  },
  60_000,
);
