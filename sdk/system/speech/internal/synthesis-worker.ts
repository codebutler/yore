import { engineEntry } from "./voices/index.ts";
import type { SpeechSamples, SpeechReply } from "./synthesis.ts";

interface Engine {
  configure?(config: Readonly<Record<string, string | number | undefined>>): void;
  load?(): Promise<void>;
  render(
    text: string,
  ): Promise<{ pcm: Float32Array | number[]; sampleRate: number; lowpass?: number } | null>;
}
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; engine: string; text: string }>) => void) | null;
  postMessage(value: SpeechReply, transfer?: Transferable[]): void;
};
let loaded: Promise<Engine> | null = null;
// Each client owns one engine configuration and sends only one request at a time.
async function synthesize({
  data,
}: MessageEvent<{ id: number; engine: string; text: string }>): Promise<void> {
  try {
    loaded ??= (async () => {
      const entry = engineEntry(data.engine);
      const engine: Engine = (await entry.load()).default;
      engine.configure?.(("config" in entry ? entry.config : undefined) ?? {});
      await engine.load?.();
      return engine;
    })();
    const rendered = await (await loaded).render(data.text);
    if (!rendered?.pcm.length) {
      scope.postMessage({ id: data.id, result: null });
      return;
    }
    const pcm = Float32Array.from(rendered.pcm);
    if (!Number.isInteger(rendered.sampleRate) || rendered.sampleRate <= 0)
      throw new Error("Invalid speech sample rate");
    const buckets = new Float64Array(256);
    for (let i = 0; i < pcm.length; i++) {
      if (!Number.isFinite(pcm[i])) throw new Error("Invalid speech sample");
      buckets[Math.min(255, Math.floor((i / pcm.length) * 256))] += Math.abs(pcm[i]);
    }
    const total = buckets.reduce((sum, value) => sum + value, 0);
    const energy = new Float32Array(257);
    let sum = 0;
    for (let i = 0; i < 256; i++) {
      sum += buckets[i];
      energy[i + 1] = total ? sum / total : (i + 1) / 256;
    }
    const result: SpeechSamples = { ...rendered, pcm, energy };
    scope.postMessage({ id: data.id, result }, [pcm.buffer, energy.buffer]);
  } catch (error) {
    scope.postMessage({
      id: data.id,
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
}
scope.onmessage = (event) => {
  synthesize(event).catch((error: unknown) => {
    // If even the error reply cannot be posted, fail the worker so its owner
    // rejects the pending request through onerror instead of losing it.
    queueMicrotask(() => {
      throw error;
    });
  });
};
