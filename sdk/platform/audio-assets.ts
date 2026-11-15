let reader: ((url: URL | RequestInfo, signal?: AbortSignal) => Promise<Uint8Array>) | null = null;
export function bindAudioAssets(next: NonNullable<typeof reader>): () => void {
  if (reader) throw new Error("Audio assets already bound");
  reader = next;
  return () => {
    if (reader === next) reader = null;
  };
}
export async function readAudioAsset(
  url: URL | RequestInfo,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (reader) return (await reader(url, signal)).slice().buffer;
  const response = await fetch(url, { signal });
  if (!response.ok) {
    const address = typeof url === "string" ? url : "href" in url ? url.href : url.url;
    throw new Error(`Audio asset: HTTP ${String(response.status)}: ${address}`);
  }
  return response.arrayBuffer();
}
