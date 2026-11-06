import type { AudioAssetReader } from "./audio-assets.ts";

/** Browser/Bun fetch realization. Keep Request bodies, headers and signal
 * semantics intact; relative URL resolution belongs to the owning realm. */
export const fetchAudioAssets: AudioAssetReader = async (input, signal) => {
  const response = await fetch(input, { signal });
  if (!response.ok) throw new Error(`Audio asset: HTTP ${response.status}: ${input}`);
  return new Uint8Array(await response.arrayBuffer());
};
