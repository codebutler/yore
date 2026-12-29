// A picture that moves, for other programs to read over PipeWire
// (pipewire/cast.c, libyore-cast.so): what a shared screen or window is.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";

const symbols = {
  yore_cast_open: { args: ["u32", "u32", "u32"], returns: "ptr" },
  yore_cast_error: { args: ["ptr"], returns: "cstring" },
  yore_cast_state: { args: ["ptr"], returns: "i32" },
  yore_cast_node: { args: ["ptr"], returns: "i64_fast" },
  yore_cast_resize: { args: ["ptr", "u32", "u32"], returns: "void" },
  yore_cast_push: { args: ["ptr", "buffer", "buffer_length", "u32", "u32"], returns: "i32" },
  yore_cast_close: { args: ["ptr"], returns: "void" },
} as const;

type Pointer = number;
interface Calls {
  yore_cast_open(width: number, height: number, fps: number): Pointer | null;
  yore_cast_error(cast: Pointer | null): unknown;
  yore_cast_state(cast: Pointer): number;
  yore_cast_node(cast: Pointer): number;
  yore_cast_resize(cast: Pointer, width: number, height: number): void;
  yore_cast_push(
    cast: Pointer,
    pixels: Uint8Array,
    bytes: Uint8Array,
    width: number,
    height: number,
  ): number;
  yore_cast_close(cast: Pointer): void;
}

/** RGBA, or RGB with a byte nobody reads, tightly packed. */
export interface CastPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export type CastState = "waiting" | "read" | "over";

export interface PipeWireCast {
  /** The node other programs read. */
  readonly node: number;
  state(): CastState;
  /** Shows `pixels` to who reads it. False when nobody took it: another
   *  picture, or this one again, is wanted later. */
  push(pixels: CastPixels): boolean;
  close(): void;
}

const NODE_WAIT_MS = 5000;

/** Opens a stream of pictures `width` by `height`. Throws, saying why, where
 *  PipeWire does not run. */
export async function openPipeWireCast(
  library: string,
  size: { readonly width: number; readonly height: number },
  fps: number,
): Promise<PipeWireCast> {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen(library, symbols).symbols;
  const cast = calls.yore_cast_open(size.width, size.height, fps);
  if (!cast) throw new Error(String(calls.yore_cast_error(null)));
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    calls.yore_cast_close(cast);
  };
  const until = performance.now() + NODE_WAIT_MS;
  let node = -1;
  for (;;) {
    // It has a place in the graph once it is ready to be linked.
    if (calls.yore_cast_state(cast) > 0) node = calls.yore_cast_node(cast);
    if (node >= 0) break;
    if (calls.yore_cast_state(cast) < 0 || performance.now() > until) {
      const why = String(calls.yore_cast_error(cast)) || "PipeWire gave the stream no place";
      close();
      throw new Error(why);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  let { width, height } = size;
  return {
    node,
    state() {
      const state = open ? calls.yore_cast_state(cast) : -1;
      return state < 0 ? "over" : state === 2 ? "read" : "waiting";
    },
    push(pixels) {
      if (!open) return false;
      if (pixels.width !== width || pixels.height !== height) {
        ({ width, height } = pixels);
        calls.yore_cast_resize(cast, width, height);
      }
      return calls.yore_cast_push(cast, pixels.data, pixels.data, width, height) === 1;
    },
    close,
  };
}
