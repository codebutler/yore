import { bindCompressionHost } from "./compression.ts";
import { streamCompressionHost } from "./stream-compression.ts";

import { applyTiles, maximumTileBytes } from "./desktop-tiles.ts";
import { inflateTiles } from "./desktop-tile-compression.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

type Request =
  | { readonly type: "seed"; readonly generation: number; readonly pixels: CanvasPixels | null }
  | {
      readonly type: "apply";
      readonly generation: number;
      readonly id: number;
      readonly bytes: Uint8Array;
      readonly encoding: "tiles" | "tiles-deflate";
    };

bindCompressionHost(streamCompressionHost);

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
let generation = 0;
let previous: CanvasPixels | null = null;

async function receive({
  data,
}: Parameters<NonNullable<typeof scope.onmessage>>[0]): Promise<void> {
  if (data.type === "seed") {
    generation = data.generation;
    previous = data.pixels;
    return;
  }
  if (data.generation !== generation || !previous) {
    scope.postMessage({ generation: data.generation, id: data.id, pixels: null });
    return;
  }
  try {
    const bytes =
      data.encoding === "tiles-deflate"
        ? await inflateTiles(data.bytes, maximumTileBytes(previous.width, previous.height))
        : data.bytes;
    const decoded = bytes ? applyTiles(previous, bytes) : null;
    if (!decoded) {
      previous = null;
      scope.postMessage({ generation, id: data.id, pixels: null });
      return;
    }
    previous = decoded;
    const output = new Uint8ClampedArray(decoded.data);
    scope.postMessage(
      {
        generation,
        id: data.id,
        pixels: { width: decoded.width, height: decoded.height, data: output },
      },
      [output.buffer],
    );
  } catch (error) {
    previous = null;
    scope.postMessage({ generation, id: data.id, error: String(error) });
  }
}
scope.onmessage = (event) => {
  receive(event).catch((error: unknown) => {
    // A failed error reply/cleanup must reach the worker owner's error event.
    queueMicrotask(() => {
      throw error;
    });
  });
};
