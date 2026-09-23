// All worker output and calls use one FIFO message channel. Writes/errors
// are delivered synchronously by the client before it dispatches a host call.
import type { RawDebugPause } from "./debug-protocol.ts";

export type Request =
  | {
      type: "init";
      id: number;
      bootstrap: string;
      /** The control block (debug-protocol.ts), present with debug or watchdog. */
      control?: SharedArrayBuffer;
      debug?: { offset: number };
      watchdog?: boolean;
    }
  | { type: "interpret"; id: number; source: string; debug?: boolean; debugOffset?: number }
  | { type: "replace"; id: number; target: string; source: string }
  | { type: "reply"; id: number; result: string | Uint8Array }
  | { type: "reply"; id: number; error: string };

export type Response =
  | { type: "result"; id: number; result: number; detail?: string }
  | { type: "result"; id: number; error: string }
  | { type: "write"; text: string }
  | { type: "error"; kind: number; module: string; line: number; message: string }
  | { type: "call"; id: number; name: string; arg: string }
  | { type: "callBin"; id: number; name: string; arg: Uint8Array }
  // Sent from inside the line hook while the worker blocks on the control block.
  | { type: "paused"; pause: RawDebugPause };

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
