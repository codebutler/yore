// All worker output and calls use one FIFO message channel. Writes/errors
// are delivered synchronously by the client before it dispatches a host call.
export type Request =
  | { type: "init"; id: number; bootstrap: string }
  | { type: "interpret"; id: number; source: string }
  | { type: "reply"; id: number; result: string | Uint8Array }
  | { type: "reply"; id: number; error: string };

export type Response =
  | { type: "result"; id: number; result: number }
  | { type: "result"; id: number; error: string }
  | { type: "write"; text: string }
  | { type: "error"; kind: number; module: string; line: number; message: string }
  | { type: "call"; id: number; name: string; arg: string }
  | { type: "callBin"; id: number; name: string; arg: Uint8Array };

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
