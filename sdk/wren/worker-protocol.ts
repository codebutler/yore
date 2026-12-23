// All worker output and calls use one FIFO message channel. Writes/errors
// are delivered synchronously by the client before it dispatches a host call.
import type { DrawingPicture } from "../platform/drawing/thread.ts";
import type { DebugMessage } from "./debug-engine.ts";
import type { LocalValue, WrenDebugVariable } from "./types.ts";
import type { SurfaceRequest } from "../platform/drawing/thread.ts";
import type { PainterCommand } from "../platform/drawing/recording-surface.ts";

export type Request =
  | {
      type: "init";
      id: number;
      bootstrap: string;
      /** Sources `import` may load, by module name (main.ts). */
      modules?: Record<string, string>;
      /** The program's own file: relative library imports resolve against it. */
      mainPath?: string;
      /** The page's `@<root>/` import roots (module-names.ts setImportRoots). */
      importRoots?: Record<string, string>;
      /** Test annotated parameters and results at run time (VMOptions). */
      checkAnnotations?: boolean;
      /** Seed unseeded `Random.new()`s from this (VMOptions). */
      randomSeed?: number;
      /** The control block (debug-protocol.ts), present with debug or watchdog. */
      control?: SharedArrayBuffer;
      /** The debugger's mailbox, present with debug. */
      mailbox?: SharedArrayBuffer;
      debug?: { offset: number; stopOnErrors?: boolean; trace?: boolean };
      watchdog?: boolean;
      /** Stamp each result with `ran` (yore.wren.watchdogDebug). */
      watchdogTrace?: boolean;
      /** Count worker-to-page host crossings for each interpret. */
      bridgeTrace?: boolean;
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
  | { type: "seed"; id: number; seed: number }
  | { type: "inspect"; id: number }
  // A Canvas's drawing surface, for the program's Painter (no reply).
  | SurfaceRequest
  // A recording surface on the worker's own drawing registry (no reply), and
  // the end of one of its frames: the result carries what it drew.
  | { type: "record"; surface: number }
  | { type: "recorded"; id: number; surface: number; frame: number }
  | { type: "reply"; id: number; result: string | Uint8Array }
  | { type: "reply"; id: number; error: string };

export type Response =
  | { readonly type: "drawing-picture"; readonly surface: number; readonly value: DrawingPicture }
  | {
      type: "result";
      id: number;
      result: number;
      detail?: string;
      globals?: WrenDebugVariable[];
      /** Drawing surfaces that showed a new frame during the request. */
      committed?: number[];
      /** What a recording surface's frame drew (a "recorded" request). */
      recorded?: PainterCommand[];
      /** When the worker started and finished the request, on the shared
       *  wall clock (watchdog-debug.ts); only when init asked for it. */
      ran?: [number, number];
      bridge?: {
        calls: Record<string, number>;
        posts: Record<string, number>;
        waitMs: number;
        runMs: number;
        started: number;
      };
    }
  | { type: "result"; id: number; error: string; committed?: number[] }
  | { type: "write"; text: string }
  // A drawing trace line (yore.wrench.frameDebug), for the page's console.
  | { type: "drawTrace"; text: string }
  // A VM-thread module loaded (yore.wren.localDebug).
  | { type: "localTrace"; text: string }
  // A picture (Request "surface" op "picture") reached its surface.
  | { type: "pictureDrawn"; surface: number }
  // The blocks a parked host call ran early (a Paint among them) are done:
  // their frames reached these surfaces, and the thread is free again.
  | { type: "frames"; committed: number[] }
  | { type: "error"; kind: number; module: string; line: number; message: string; context?: number }
  | { type: "call"; id: number; name: string; arg: string; context?: number }
  | { type: "callBin"; id: number; name: string; arg: Uint8Array; context?: number }
  // A one-way host call (Host.post): no id, no reply; `frames` is where it
  // was made, for a failure's stack trace (VMHost.post).
  | {
      type: "post";
      name: string;
      arg: string | readonly LocalValue[];
      frames?: string;
      context?: number;
    }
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
