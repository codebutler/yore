import { bindCompressionHost } from "../../../platform/compression.ts";
import { streamCompressionHost } from "../../../platform/stream-compression.ts";

// The chunk worker: FastCDC + SHA-256 + deflate-raw for version snapshots
// (chunk-codec.ts), off the main thread per .claude/rules/workers.md — a
// multi-megabyte file is hundreds of hashes and compressions.
//
// Protocol: { id, streams: ArrayBuffer[] } → { id, results: EncodedChunk[][] }
// (chunk data transferred back) or { id, error }.

import { encodeStream, type EncodedChunk } from "./chunk-codec.ts";

import type { ChunkRequest, ChunkReply } from "./chunk-protocol.ts";
bindCompressionHost(streamCompressionHost);
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<ChunkRequest>) => unknown) | null;
  postMessage(message: ChunkReply, transfer?: Transferable[]): void;
};

scope.onmessage = async (e) => {
  const { id, streams } = e.data;
  try {
    const results: EncodedChunk[][] = [];
    for (const s of streams) results.push(await encodeStream(new Uint8Array(s)));
    scope.postMessage(
      { id, results },
      results.flatMap((r) => r.map((c) => c.data)),
    );
  } catch (err) {
    scope.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
