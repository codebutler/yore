import type { sniffBatchSync } from "./magic-core.ts";

/** Closed libmagic worker protocol: one reply per owner-issued request id. */
export interface MagicRequest {
  id: number;
  buffers: ArrayBuffer[];
}
export type MagicResults = ReturnType<typeof sniffBatchSync>;
export type MagicReply = { id: number; results: MagicResults } | { id: number; error: string };
