import { loadRuntimeBundle } from "./runtime-bundle.ts";
import { readAudioAsset } from "../audio-assets.ts";
/** soundfont-player exposes its asset loader; both hosts use the same byte path. */
export async function loadSampleRuntime(url: string): Promise<void> {
  await loadRuntimeBundle(url);
  const runtime = globalThis as typeof globalThis & {
    loadAudio?: { fetch(url: string, type: string): Promise<unknown> };
  };
  if (!runtime.loadAudio) throw new Error("Soundfont asset loader unavailable");
  runtime.loadAudio.fetch = async (source, type) => {
    const bytes = await readAudioAsset(source);
    return type === "text" ? new TextDecoder().decode(bytes) : bytes;
  };
}
