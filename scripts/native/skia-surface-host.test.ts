import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { drawingBackend, type PixelsSpec } from "../../sdk/platform/drawing/surfaces.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { createNativeSurfaceHost } from "./skia-surface-host.ts";
import type { DrawingPicture } from "../../sdk/platform/drawing/thread.ts";
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;
nativeTest(
  "native command surfaces use Skia metrics, raster readback and owned teardown",
  async () => {
    if (!library) throw new Error("Missing native Skia library");
    const backend = createNativeSkia(library);
    const failures: string[] = [];
    const pictures: DrawingPicture[] = [];
    const reads: (PixelsSpec | null)[] = [];
    let releases = 0;
    const host = createNativeSurfaceHost(
      {
        trace() {},
        pictureDrawn() {},
        failed: (message) => failures.push(message),
        picture: (_id, value) => pictures.push(value),
        pixels: (_id, _request, value) => reads.push(value),
      },
      () => ({
        kit: backend.kit,
        dispose() {
          releases++;
          backend.dispose();
        },
      }),
      (path) => readFileSync(join(import.meta.dir, "../..", path)),
    );
    try {
      host.handle({
        type: "surface",
        op: "attach",
        surface: 8301,
        target: { type: "drawing-command-stream", displayPaced: true },
        root: "file:///unused/",
        size: { width: 40, height: 24, density: 1 },
        appearance: { colorScheme: "light", palette: themePalette("light") },
      });
      await host.ready();
      expect(failures).toEqual([]);
      const draw = drawingBackend(8301, 1);
      expect(draw.measureText("MMMM", null)).toBeGreaterThan(draw.measureText("M", null));
      expect(draw.textAscent(null)).toBeGreaterThan(0);
      draw.clear("#102030");
      draw.drawText(
        "M",
        3,
        17,
        {
          color: "#ffffff",
          alpha: 1,
          mode: "fill",
          strokeWidth: 1,
          cap: "butt",
          join: "miter",
          miter: 4,
          antialias: true,
          blend: "sourceOver",
          shader: null,
          pathEffect: null,
          maskFilter: null,
          imageFilter: null,
        },
        null,
      );
      draw.drawPixels(
        { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) },
        39,
        23,
        null,
        null,
        null,
      );
      expect(await host.flush()).toEqual([8301]);
      expect(await host.flush()).toEqual([]);
      expect(pictures).toHaveLength(1);
      host.handle({ type: "surface", op: "read", surface: 8301, request: 1 });
      await host.ready();
      expect(failures).toEqual([]);
      const pixels = reads[0];
      expect(pixels?.width).toBe(40);
      expect(
        pixels?.data.some(
          (channel, index) => index % 4 === 0 && channel > 32 && index < pixels.data.length - 4,
        ),
      ).toBe(true);
      expect(Array.from(pixels?.data.slice(0, 4) ?? [])).toEqual([16, 32, 48, 255]);
      expect(Array.from(pixels?.data.slice(-4) ?? [])).toEqual([255, 0, 0, 255]);
      host.handle({
        type: "surface",
        op: "resize",
        surface: 8301,
        size: { width: 20, height: 12, density: 2 },
      });
      await host.ready();
      drawingBackend(8301, 2).clear("#ffffff");
      await host.flush();
      expect(pictures[1]?.size).toEqual({ width: 20, height: 12, density: 2 });
    } finally {
      await host.dispose();
    }
    await host.dispose();
    expect(releases).toBe(1);
    expect(backend.resources).toBe(0);
    expect(() => drawingBackend(8301, 3)).toThrow("not drawn here");
    expect(() => {
      host.handle({ type: "surface", op: "detach", surface: 8301 });
    }).toThrow("disposed");
  },
);

nativeTest(
  "failed font attachment releases native ownership and disposal clears the named failure",
  async () => {
    if (!library) throw new Error("Missing native Skia library");
    const backend = createNativeSkia(library);
    const failures: string[] = [];
    const reads: (PixelsSpec | null)[] = [];
    const host = createNativeSurfaceHost(
      {
        trace() {},
        picture() {},
        pictureDrawn() {},
        failed: (message) => {
          failures.push(message);
        },
        pixels: (_id, _request, value) => {
          reads.push(value);
        },
      },
      () => backend,
      () => {
        throw new Error("font asset unavailable");
      },
    );
    host.handle({
      type: "surface",
      op: "attach",
      surface: 8302,
      target: { type: "drawing-command-stream", displayPaced: true },
      root: "file:///unused/",
      size: { width: 10, height: 10, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
    });
    host.handle({ type: "surface", op: "read", surface: 8302, request: 1 });
    await host.ready();
    expect(failures).toEqual(["font asset unavailable"]);
    expect(reads).toEqual([null]);
    expect(backend.resources).toBe(0);
    expect(() => drawingBackend(8302, 1)).toThrow("failed to attach: font asset unavailable");
    await host.dispose();
    expect(() => drawingBackend(8302, 1)).toThrow("not drawn here");
  },
);

nativeTest(
  "disposal waits for queued attachment before releasing its real native resources",
  async () => {
    if (!library) throw new Error("Missing native Skia library");
    const backend = createNativeSkia(library);
    const failures: string[] = [];
    const host = createNativeSurfaceHost(
      {
        trace() {},
        picture() {},
        pictureDrawn() {},
        pixels() {},
        failed: (message) => {
          failures.push(message);
        },
      },
      () => backend,
      (path) => readFileSync(join(import.meta.dir, "../..", path)),
    );
    host.handle({
      type: "surface",
      op: "attach",
      surface: 8303,
      target: { type: "drawing-command-stream", displayPaced: true },
      root: "file:///unused/",
      size: { width: 10, height: 10, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
    });
    const first = host.dispose();
    expect(host.dispose()).toBe(first);
    await first;
    expect(failures).toEqual([]);
    expect(backend.resources).toBe(0);
    expect(() => drawingBackend(8303, 1)).toThrow("not drawn here");
  },
);

nativeTest(
  "repeated native attach replaces resources and detach does not accumulate ownership",
  async () => {
    if (!library) throw new Error("Missing native Skia library");
    const backend = createNativeSkia(library);
    const failures: string[] = [];
    const host = createNativeSurfaceHost(
      {
        trace() {},
        picture() {},
        pictureDrawn() {},
        pixels() {},
        failed: (message) => {
          failures.push(message);
        },
      },
      () => backend,
      (path) => readFileSync(join(import.meta.dir, "../..", path)),
    );
    const attach = () => {
      host.handle({
        type: "surface",
        op: "attach",
        surface: 8304,
        target: { type: "drawing-command-stream", displayPaced: true },
        root: "file:///unused/",
        size: { width: 10, height: 10, density: 1 },
        appearance: { colorScheme: "light", palette: themePalette("light") },
      });
    };
    try {
      attach();
      await host.ready();
      const baseline = backend.resources;
      for (let i = 0; i < 8; i++) {
        attach();
        await host.ready();
        expect(backend.resources).toBe(baseline);
      }
      host.handle({ type: "surface", op: "detach", surface: 8304 });
      attach();
      await host.ready();
      expect(backend.resources).toBe(baseline);
      host.handle({ type: "surface", op: "detach", surface: 8304 });
      await host.ready();
      expect(failures).toEqual([]);
    } finally {
      await host.dispose();
    }
    expect(backend.resources).toBe(0);
  },
);
