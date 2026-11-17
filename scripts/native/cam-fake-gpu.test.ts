import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import { bindCameraHost } from "../../sdk/platform/camera.ts";
import { startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const enabled =
  process.platform === "darwin" && !!library && process.env.YORE_SKIA_GPU_TESTS === "1";

test.skipIf(!enabled)(
  "Cam shows live frames, changes filter, applies a person mask, and saves JPEG on native Skia",
  async () => {
    const journey = await startPageJourney(
      required(library, "scripts/native/cam-fake-gpu.test.ts:13"),
      "cam-fake",
    );
    const width = 64;
    const height = 48;
    const frame = new Uint8Array(width * height * 4);
    const mask = new Uint8Array(frame.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        frame.set([(x * 255) / width, (y * 255) / height, 80, 255], i);
        mask.set([0, 0, 0, x < width / 2 ? 255 : 0], i);
      }
    let opens = 0;
    let frames = 0;
    let masks = 0;
    let closes = 0;
    let segmenting = false;
    const unbind = bindCameraHost({
      open() {
        return promiseFrom(() => {
          opens++;
          return {
            frame() {
              return promiseFrom(() => {
                frames++;
                return { width, height, data: frame };
              });
            },
            segmentation: {
              start() {
                segmenting = true;
              },
              stop() {
                segmenting = false;
              },
              get loading() {
                return segmenting && masks === 0;
              },
              mask() {
                return promiseFrom(() => {
                  masks++;
                  return { width, height, data: mask };
                });
              },
            },
            close() {
              closes++;
            },
          };
        });
      },
    });
    const apps = await import("../../sdk/system/apps.ts");
    const click = async (text: string) => {
      await journey.until(
        `${text} control`,
        () => journey.find((content) => content.text === text) !== null,
      );
      const target = required(
        journey.find((content) => content.text === text),
        "scripts/native/cam-fake-gpu.test.ts:64",
      );
      const x = target.rect.left + target.rect.width / 2;
      const y = target.rect.top + target.rect.height / 2;
      journey.mouse(0x400, x, y);
      journey.mouse(0x401, x, y);
      journey.mouse(0x402, x, y);
      await Bun.sleep(120);
    };
    try {
      await apps.openApp("cam");
      await journey.until("Cam's live preview", () => frames >= 3);
      await journey.until(
        "Cam's painted preview",
        () => journey.find((content) => (content.text ?? "").includes("64×48")) !== null,
      );
      expect(opens).toBe(1);
      expect(apps.appWindows("cam")).toHaveLength(1);
      let preview = new Uint8Array();
      let previewInk = 0;
      for (let attempt = 0; attempt < 30 && previewInk <= 500; attempt++) {
        preview = journey.desktop.renderer.screenshot();
        const previewPng = PNG.sync.read(Buffer.from(preview));
        previewInk = 0;
        for (
          let y = Math.round((previewPng.height * 175) / 720);
          y < (previewPng.height * 380) / 720;
          y++
        )
          for (
            let x = Math.round((previewPng.width * 150) / 1024);
            x < (previewPng.width * 500) / 1024;
            x++
          ) {
            const i = (y * previewPng.width + x) * 4;
            if (
              required(previewPng.data[i + 1], "scripts/native/cam-fake-gpu.test.ts:99") >
                required(previewPng.data[i], "scripts/native/cam-fake-gpu.test.ts:99") + 15 &&
              required(previewPng.data[i + 1], "scripts/native/cam-fake-gpu.test.ts:100") >
                required(previewPng.data[i + 2], "scripts/native/cam-fake-gpu.test.ts:100") + 10 &&
              required(previewPng.data[i + 1], "scripts/native/cam-fake-gpu.test.ts:101") > 70
            )
              previewInk++;
          }
        if (previewInk <= 500) await Bun.sleep(100);
      }
      expect(previewInk).toBeGreaterThan(500);
      if (process.env.YORE_CAM_FAKE_SCREENSHOT)
        await Bun.write(process.env.YORE_CAM_FAKE_SCREENSHOT, preview);
      journey.focusWindow();
      await click("ASCII");
      await click("CRT");
      await journey.until("CRT filter label", () => journey.find((c) => c.text === "CRT") !== null);
      const crt = PNG.sync.read(Buffer.from(journey.desktop.renderer.screenshot()));
      await click("CRT");
      await click("NO BG");
      await journey.until("person mask", () => masks > 0);
      expect(segmenting).toBe(true);
      const noBg = PNG.sync.read(Buffer.from(journey.desktop.renderer.screenshot()));
      expect(noBg.width).toBe(crt.width);
      expect(noBg.height).toBe(crt.height);
      let changed = 0;
      for (let i = 0; i < crt.data.length; i += 4)
        if (
          crt.data[i] !== noBg.data[i] ||
          crt.data[i + 1] !== noBg.data[i + 1] ||
          crt.data[i + 2] !== noBg.data[i + 2]
        )
          changed++;
      expect(changed).toBeGreaterThan(2_000);
      await click("SNAP");
      await journey.until("saved Cam snapshot", async () =>
        (await journey.files.list("/Home/Desktop")).some((file) => file.name.startsWith("Snap-")),
      );
      const saved = required(
        (await journey.files.list("/Home/Desktop")).find((file) => file.name.startsWith("Snap-")),
        "scripts/native/cam-fake-gpu.test.ts:135",
      );
      const blob = await journey.files.readBlob(saved.path);
      expect(blob.type).toBe("image/jpeg");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      expect(Array.from(bytes.subarray(0, 3))).toEqual([255, 216, 255]);
      const image = journey.desktop.renderer.native.kit.MakeImageFromEncoded(bytes);
      try {
        expect(image?.width()).toBe(640);
        expect(image?.height()).toBe(480);
      } finally {
        image?.delete();
      }
    } finally {
      {
        apps.killApp("cam");
        await Promise.resolve();
      }
      unbind();
      await journey.dispose();
    }
    expect(closes).toBe(1);
  },
  30_000,
);
