// MeshView on a host without worker WebGL (the iOS desktop, a native
// desktop without ANGLE): the host hands the mesh worker a native pixel
// surface, and the worker draws the mesh in software and publishes RGBA
// frames on the surface's frame port.
import { expect, test } from "bun:test";
import { createNativePixelWorkerSurfaces } from "../native/pixels/worker-surfaces.ts";
import { createMeshHost } from "./mesh-host.ts";
import type { SkiaApi } from "./skia-api.ts";

test("the mesh worker draws Teapot.obj into a native pixel surface", async () => {
  const obj = await Bun.file(new URL("../../../documents/teapot.obj", import.meta.url)).text();
  const imported: { width: number; height: number; pixels: Uint8Array }[] = [];
  const kit = {
    ColorType: { RGBA_8888: 0 },
    AlphaType: { Unpremul: 0 },
    ColorSpace: { SRGB: 0 },
    MakeImage(info: { width: number; height: number }, pixels: Uint8Array) {
      imported.push({ width: info.width, height: info.height, pixels });
      return {};
    },
  } as unknown as SkiaApi;
  const surfaces = createNativePixelWorkerSurfaces(kit);
  const failures: string[] = [];
  let framed: () => void = () => {};
  const frame = new Promise<void>((resolve) => {
    framed = resolve;
  });
  const lease = surfaces.open(96, 72, "webgl-or-software", () => {
    framed();
  });
  const host = createMeshHost(
    lease.transfer,
    { geometry: { obj }, color: [0.8, 0.5, 0.2], yaw: 0.4, pitch: 0.3, spin: 0, distance: 8 },
    96,
    72,
    1,
    () => {},
    (message) => failures.push(message),
    () => {},
  );
  try {
    await Promise.race([
      frame,
      new Promise((_, reject) =>
        setTimeout(() => {
          reject(new Error(`no frame; failures: ${failures.join("; ")}`));
        }, 10_000),
      ),
    ]);
    expect(failures).toEqual([]);
    expect(lease.take()).not.toBeNull();
    const [first] = imported;
    if (!first) throw new Error("no frame imported");
    expect(first.width).toBe(96);
    expect(first.height).toBe(72);
    let lit = 0;
    for (let i = 0; i < first.pixels.length; i += 4) if ((first.pixels[i] ?? 0) > 0) lit++;
    expect(lit).toBeGreaterThan(96 * 72 * 0.1);
  } finally {
    await host.dispose();
    lease.close();
    surfaces.dispose();
  }
});
