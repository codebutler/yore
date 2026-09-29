// All worker output and calls use one FIFO message channel. Writes/errors
// are delivered synchronously by the client before it dispatches a host call.
import type { DebugMessage } from "./debug-engine.ts";
import type { DrawingAppearance, DrawingSurfaceSize } from "../platform/drawing/thread.ts";
import type { PictureCommand } from "../platform/drawing/surfaces.ts";

export type Request =
  | {
      type: "init";
      id: number;
      bootstrap: string;
      /** Sources `import` may load, by module name (main.ts). */
      modules?: Record<string, string>;
      /** The control block (debug-protocol.ts), present with debug or watchdog. */
      control?: SharedArrayBuffer;
      /** The debugger's mailbox, present with debug. */
      mailbox?: SharedArrayBuffer;
      debug?: { offset: number; stopOnErrors?: boolean; trace?: boolean };
      watchdog?: boolean;
      /** Stamp each result with `ran` (yore.wren.watchdogDebug). */
      watchdogTrace?: boolean;
      /** Answer `@wren-thread vm` modules in the worker (a stdlib VM). */
      local?: boolean;
      /** Report each VM-thread module load (yore.wren.localDebug). */
      localTrace?: boolean;
    }
  | {
      type: "interpret";
      id: number;
      source: string;
      debug?: boolean;
      debugOffset?: number;
      stepInto?: boolean;
    }
  | { type: "replace"; id: number; target: string; source: string }
  // A Canvas's drawing surface, for the program's Painter (no reply).
  | {
      type: "surface";
      op: "attach";
      surface: number;
      canvas: OffscreenCanvas;
      size: DrawingSurfaceSize;
      appearance: DrawingAppearance;
      /** The site's root URL (CanvasKit, fonts): a Blob worker has none. */
      root: string;
      /** Trace the drawing (yore.wrench.frameDebug): the worker has no storage. */
      trace?: boolean;
    }
  | { type: "surface"; op: "resize"; surface: number; size: DrawingSurfaceSize }
  | { type: "surface"; op: "appearance"; surface: number; appearance: DrawingAppearance }
  | { type: "surface"; op: "detach"; surface: number }
  | {
      type: "surface";
      op: "picture";
      surface: number;
      frame: number;
      picture: readonly PictureCommand[];
    }
  | { type: "reply"; id: number; result: string | Uint8Array }
  | { type: "reply"; id: number; error: string };

export type Response =
  | {
      type: "result";
      id: number;
      result: number;
      detail?: string;
      /** Drawing surfaces that showed a new frame during the request. */
      committed?: number[];
      /** When the worker started and finished the request, on the shared
       *  wall clock (watchdog-debug.ts); only when init asked for it. */
      ran?: [number, number];
    }
  | { type: "result"; id: number; error: string; committed?: number[] }
  | { type: "write"; text: string }
  // A drawing trace line (yore.wrench.frameDebug), for the page's console.
  | { type: "drawTrace"; text: string }
  // A VM-thread module loaded (yore.wren.localDebug).
  | { type: "localTrace"; text: string }
  // A picture (Request "surface" op "picture") reached its surface.
  | { type: "pictureDrawn"; surface: number }
  | { type: "error"; kind: number; module: string; line: number; message: string }
  | { type: "call"; id: number; name: string; arg: string }
  | { type: "callBin"; id: number; name: string; arg: Uint8Array }
  // Sent from inside the hooks while the worker blocks on the control block:
  // stops, command replies, and host calls from code a command runs.
  | DebugMessage;

// Transfer a whole owned buffer. A sliced view must not detach unrelated
// bytes, nor can a SharedArrayBuffer be transferred. Those cases need a copy
// into an owned buffer first. The shim already copies arguments out of wasm.
export function transferableBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  )
    return bytes as Uint8Array<ArrayBuffer>;
  return bytes.slice();
}
