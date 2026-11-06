/** The owning host reads the original request; shared audio code owns the bytes. */
export type AudioAssetReader = (
  input: URL | RequestInfo,
  signal?: AbortSignal,
) => Promise<Uint8Array>;

let reader: AudioAssetReader | null = null;
export function bindAudioAssets(next: AudioAssetReader): () => void {
  if (reader) throw new Error("Audio assets already bound");
  reader = next;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (reader === next) reader = null;
  };
}
export async function readAudioAsset(
  url: URL | RequestInfo,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (!reader) throw new Error("unavailable: audio asset reader");
  return (await reader(url, signal)).slice().buffer;
}
