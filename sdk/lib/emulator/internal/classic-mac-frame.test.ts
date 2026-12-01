import { required as requireFixture } from "../../../std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../../gui/internal/widgets/box.ts";
import { Canvas } from "../../../gui/internal/widgets/canvas.ts";
import { startEngine } from "../../emulator.ts";
import { startBasiliskEngine } from "./basilisk-host.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { SkiaWidgetRenderer } from "../../../platform/renderer/skia-renderer.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { bindWorkerHost } from "../../../platform/worker-host.ts";
import { nativeWorkerHost } from "../../../platform/native/worker-host.ts";

let releaseWorkers: () => Promise<void>;
beforeAll(() => {
  releaseWorkers = bindWorkerHost(nativeWorkerHost);
});
afterAll(async () => {
  await releaseWorkers();
});

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function guestCanvas(width: number, height: number) {
  const canvas = new Canvas().backing(width, height).w("auto").h("auto");
  const root = new Box().w(width).h(height).child(canvas);
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "classic-mac-frame.test.ts:31: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  return {
    canvas,
    pixel(x: number, y: number): number[] {
      root.flush();
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          image.readPixels(x, y, {
            width: 1,
            height: 1,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          }) ?? [],
        );
      } finally {
        image.delete();
      }
    },
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

async function waitForWhite(pixel: () => number[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let value: number[] = [];
  do {
    value = pixel();
    if (value.every((component) => component === 255) && value.length === 4) return;
    await Bun.sleep(100);
  } while (Date.now() < deadline);
  expect(value).toEqual([255, 255, 255, 255]);
}

async function bundled(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(new URL(`../../../../vendor/${name}`, import.meta.url)));
}

test("Mini vMac publishes a visible frame to a retained Skia Canvas in Bun", async () => {
  const guest = guestCanvas(512, 342);
  let engine: Awaited<ReturnType<typeof startEngine>> | null = null;
  try {
    engine = await startEngine({
      engineUrl: new URL("../../../../vendor/minivmac/minivmac.mjs", import.meta.url).href,
      canvas: guest.canvas,
      romBytes: await bundled("minivmac/vMac-Plus.rom"),
      diskBytes: await bundled("minivmac/System-6.0.8.dsk"),
    });
    await waitForWhite(() => guest.pixel(256, 0), 12000);
  } finally {
    await engine?.destroy();
    guest.dispose();
  }
}, 15000);

test("Basilisk II publishes a visible frame to a retained Skia Canvas in Bun", async () => {
  const guest = guestCanvas(640, 480);
  let engine: Awaited<ReturnType<typeof startBasiliskEngine>> | null = null;
  try {
    engine = await startBasiliskEngine({
      engineUrl: new URL("../../../../vendor/basiliskii/BasiliskII.mjs", import.meta.url).href,
      canvas: guest.canvas,
      romBytes: await bundled("basiliskii/Quadra-650.rom"),
      diskBytes: gunzipSync(
        await readFile(
          new URL(
            "../../../../infra/package-inputs/system75/System-7.5.HD.dsk.gz",
            import.meta.url,
          ),
        ),
      ),
      extraDisks: [{ name: "/Infinite HD", bytes: await bundled("basiliskii/Infinite-HD.dsk") }],
    });
    await waitForWhite(() => guest.pixel(256, 0), 23000);
  } finally {
    await engine?.destroy();
    guest.dispose();
  }
}, 30000);
