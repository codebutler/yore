import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { installGreenfieldPage } from "./greenfield-page.ts";

test("the page gives Greenfield 2D canvases, a null scene GL and the desktop's size", async () => {
  const root = new URL("../../../../", import.meta.url).href;
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = [
    "document",
    "window",
    "screen",
    "ImageData",
    "createImageBitmap",
    "ResizeObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ].map((name) => [name, scope[name]] as const);
  try {
    const page = await installGreenfieldPage(root);
    page.setOutputSize(1280, 720);
    const document = scope.document as {
      body: { clientWidth: number };
      documentElement: { clientHeight: number };
      createElement(tag: string): {
        width: number;
        height: number;
        getContext(kind: string): Record<string, unknown> | null;
      };
    };
    expect(document.body.clientWidth).toBe(1280);
    expect(document.documentElement.clientHeight).toBe(720);

    // A cursor-style canvas: its context answers `canvas` with the element,
    // and another element is drawable.
    const source = document.createElement("canvas");
    source.width = 4;
    source.height = 4;
    const paint = requireFixture(
      source.getContext("2d"),
      'greenfield-page.test.ts:37: expected source.getContext("2d")',
    );
    paint.fillStyle = "#ff0000";
    (paint.fillRect as (...a: number[]) => void)(0, 0, 4, 4);
    const target = document.createElement("canvas");
    target.width = 4;
    target.height = 4;
    const context = requireFixture(
      target.getContext("2d"),
      'greenfield-page.test.ts:43: expected target.getContext("2d")',
    );
    expect(context.canvas).toBe(target);
    (context.drawImage as (image: unknown, x: number, y: number) => void)(source, 0, 0);
    const read = (context.getImageData as (...a: number[]) => { data: Uint8ClampedArray })(
      0,
      0,
      1,
      1,
    );
    expect([...read.data]).toEqual([255, 0, 0, 255]);

    // The scene's GL takes every call and reports success.
    const gl = requireFixture(
      document.createElement("canvas").getContext("webgl"),
      'greenfield-page.test.ts:55: expected document.createElement("canvas").getContext("webgl")',
    ) as Record<string, (...a: unknown[]) => unknown>;
    expect(gl.getError()).toBe(gl.NO_ERROR as unknown as number);
    expect(gl.getProgramParameter({}, 0)).toBe(true);
    expect(typeof gl.createTexture()).toBe("object");
    expect(gl.drawArrays(0, 0, 3)).toBeUndefined();

    // A decoded bitmap reads back as RGBA.
    const ImageData = scope.ImageData as new (d: Uint8ClampedArray, w: number, h: number) => object;
    const createImageBitmap = scope.createImageBitmap as (source: object) => Promise<object>;
    const bitmap = await createImageBitmap(
      new ImageData(new Uint8ClampedArray([1, 2, 3, 255]), 1, 1),
    );
    expect([...page.pixels(bitmap, 1, 1)]).toEqual([1, 2, 3, 255]);

    // navigator.clipboard is an inert object so Greenfield's built-in
    // selection shim does not register conflicting text-only listeners.
    const nav = scope.navigator as { clipboard?: Record<string, unknown> };
    expect(nav.clipboard).toEqual({});
    expect("read" in (nav.clipboard ?? {})).toBe(false);
    expect("readText" in (nav.clipboard ?? {})).toBe(false);
    expect("write" in (nav.clipboard ?? {})).toBe(false);
    expect("writeText" in (nav.clipboard ?? {})).toBe(false);
  } finally {
    for (const [name, value] of saved) scope[name] = value;
  }
});
