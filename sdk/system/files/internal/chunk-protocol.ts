import type { EncodedChunk } from "./chunk-codec.ts";

/** Owned buffers are transferred to the chunk worker. */
export interface ChunkRequest {
  id: number;
  streams: ArrayBuffer[];
}

export type ChunkReply = { id: number; results: EncodedChunk[][] } | { id: number; error: string };
