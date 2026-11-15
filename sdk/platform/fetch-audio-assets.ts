import type { AudioAssetReader } from "./audio-assets.ts";

/** Browser/Bun fetch realization. Keep Request bodies, headers and signal
 * semantics intact; relative URL resolution belongs to the owning realm. */
export const fetchAudioAssets: AudioAssetReader = async (input, signal) => {
  const response = await fetch(input, { signal });
  // Retain native template coercion for Request/URL/string transport diagnostics.
  // oxlint-disable-next-line typescript/no-base-to-string, typescript/restrict-template-expressions
  if (!response.ok) throw new Error(`Audio asset: HTTP ${String(response.status)}: ${input}`);
  return new Uint8Array(await response.arrayBuffer());
};
