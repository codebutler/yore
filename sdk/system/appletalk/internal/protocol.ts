// The message protocol between the page (./client.ts) and the station worker
// (./worker.ts). Bytes cross as ArrayBuffers and are transferred, never
// copied; records keep the ABI's own encoding (./records.ts).
//
// `station` defaults to `"main"` (Yore's own station); secondary stations
// (YoreNet-neighbors-in-Chooser proxies) run inside the same worker and share
// the LAN port through the worker's L2 frame switch.

import type { ServerSession } from "./records.ts";

/** Page → worker. */
export type ToStation =
  /** Load the module and open the primary station. */
  | { readonly t: "open"; readonly mac: readonly number[]; readonly logLevel: number }
  /** Open a secondary peer-proxy station inside the same worker. */
  | {
      readonly t: "openPeer";
      readonly station: string;
      readonly mac: readonly number[];
      readonly logLevel: number;
    }
  /** Close and release a secondary peer-proxy station. */
  | { readonly t: "closePeer"; readonly station: string }
  /** One frame from the LAN. */
  | { readonly t: "frame"; readonly bytes: ArrayBuffer }
  /** A request record; answered by a `response` with the same `rid`. */
  | {
      readonly t: "request";
      readonly station?: string;
      readonly rid: number;
      readonly op: number;
      readonly payload: ArrayBuffer;
    }
  /** A volume reply record. */
  | { readonly t: "volumeReply"; readonly station?: string; readonly record: ArrayBuffer }
  /** Turn the per-turn trace on or off. */
  | { readonly t: "debug"; readonly on: boolean };

/** Worker → page. */
export type FromStation =
  | { readonly t: "ready" }
  /** The primary module could not be loaded or opened. */
  | { readonly t: "failed"; readonly message: string }
  | { readonly t: "peerReady"; readonly station: string }
  | { readonly t: "peerFailed"; readonly station: string; readonly message: string }
  | { readonly t: "frame"; readonly bytes: ArrayBuffer }
  | {
      readonly t: "response";
      readonly station?: string;
      readonly rid: number;
      readonly status: number;
      readonly payload: ArrayBuffer;
    }
  | { readonly t: "volumeCall"; readonly station?: string; readonly record: ArrayBuffer }
  | { readonly t: "log"; readonly level: number; readonly text: string }
  /** A Mac opened a session with the server. */
  | { readonly t: "sessionOpened"; readonly station?: string; readonly session: ServerSession }
  /** A server session ended (records.ts SESSION_CLOSED). */
  | {
      readonly t: "sessionClosed";
      readonly station?: string;
      readonly id: number;
      readonly reason: number;
    }
  /** A client session was lost: 1 its server closed it, 2 timed out. */
  | { readonly t: "clientLost"; readonly handle: number; readonly reason: number }
  /** An ASP Attention from a client session's server. */
  | {
      readonly t: "clientAttention";
      readonly handle: number;
      readonly code: number;
      readonly minutes: number;
      readonly flags: number;
    }
  /** One turn's numbers (only while the trace is on). */
  | {
      readonly t: "turn";
      readonly framesIn: number;
      readonly framesLost: number;
      readonly framesOut: number;
      readonly polls: number;
      readonly wait: number;
      readonly ms: number;
    };

/** An ArrayBuffer holding exactly `bytes` (a copy only when it is a view). */
export function ownBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  )
    return bytes.buffer;
  return bytes.slice().buffer;
}
