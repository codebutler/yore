// The page's raster worker: a module worker owning a CanvasKit of its own,
// where raster.ts's frames are drawn and PNGs encoded and decoded, so a
// snapshot never blocks the desktop (.claude/rules/workers.md). The work
// itself is raster-core.ts. The first message is `init` (the site's root, and
// the page's compiled CanvasKit when it has one); every other request waits
// for the kit and the faces, then answers `{ id, result }` or
// `{ id, error }`, its pixels and bytes transferred.

import type { CanvasKit, Typeface } from "../../../vendor/canvaskit/canvaskit.cjs";
import { loadDrawingKit, loadFaces } from "./canvaskit-surface.ts";
import {
  decodePngWith,
  encodePngWith,
  rasterizeWith,
  type RasterImage,
  type RasterSize,
} from "./raster-core.ts";
import type { PainterCommand } from "./recording-surface.ts";
import { loadOnceUntilFailure } from "./load-once.ts";
import { comparePixels, type PixelDiff } from "./image-diff.ts";

export type RasterRequest =
  | { readonly op: "init"; readonly root: string; readonly kitModule?: WebAssembly.Module }
  | {
      readonly id: number;
      readonly op: "rasterize";
      readonly commands: readonly PainterCommand[];
      readonly size: RasterSize;
      readonly scheme: "light" | "dark";
    }
  | { readonly id: number; readonly op: "encode"; readonly image: RasterImage }
  | { readonly id: number; readonly op: "decode"; readonly png: Uint8Array }
  | { readonly id: number; readonly op: "diff"; readonly a: RasterImage; readonly b: RasterImage };

export type RasterResponse =
  | { readonly id: number; readonly result: RasterImage | Uint8Array | PixelDiff | null }
  | { readonly id: number; readonly error: string };

interface Scope {
  onmessage: ((event: MessageEvent<RasterRequest>) => void) | null;
  postMessage(message: RasterResponse, transfer: Transferable[]): void;
}
const scope = self as unknown as Scope;

/** The kit and the faces, loaded on the first request after `init`; a
 *  failed load is tried again by the next request, not kept as the answer. */
let ready: (() => Promise<{ kit: CanvasKit; fonts: Map<string, Typeface | null> }>) | null = null;

scope.onmessage = ({ data }) => {
  if (data.op === "init") {
    const assets = { root: data.root, ...(data.kitModule ? { kitModule: data.kitModule } : {}) };
    ready = loadOnceUntilFailure(async () => {
      const kit = await loadDrawingKit(assets);
      return { kit, fonts: await loadFaces(kit, assets) };
    });
    void ready().catch(() => {});
    return;
  }
  void answer(data);
};

/** Bytes that own their whole buffer (so transferring it moves nothing else). */
function own(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
}

async function answer(request: Exclude<RasterRequest, { op: "init" }>): Promise<void> {
  try {
    if (request.op === "diff") {
      // No kit needed: a walk over the two images' pixels.
      const found = comparePixels(request.a, request.b);
      const rgba = found && own(found.diff.rgba);
      scope.postMessage(
        {
          id: request.id,
          result: found && rgba ? { ...found, diff: { ...found.diff, rgba } } : null,
        },
        rgba ? [rgba.buffer] : [],
      );
      return;
    }
    if (!ready) throw new Error("The raster worker was not initialised.");
    const { kit, fonts } = await ready();
    if (request.op === "rasterize") {
      const drawn = rasterizeWith(kit, fonts, request.commands, request.size, request.scheme);
      const rgba = own(drawn.rgba);
      scope.postMessage({ id: request.id, result: { ...drawn, rgba } }, [rgba.buffer]);
    } else if (request.op === "encode") {
      const png = own(encodePngWith(kit, request.image));
      scope.postMessage({ id: request.id, result: png }, [png.buffer]);
    } else {
      const decoded = decodePngWith(kit, request.png);
      const rgba = own(decoded.rgba);
      scope.postMessage({ id: request.id, result: { ...decoded, rgba } }, [rgba.buffer]);
    }
  } catch (err) {
    scope.postMessage(
      { id: request.id, error: err instanceof Error ? err.message : String(err) },
      [],
    );
  }
}
