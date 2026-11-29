import { engineEntry } from "./voices/index.ts";
import type { SpeechSamples, SynthesisRequest, SynthesisReply } from "./synthesis-contract.ts";
import type { WorkerScope } from "../../../platform/worker-scope.ts";

interface Engine {
  configure?(config: Readonly<Record<string, string | number | undefined>>): void;
  load?(): Promise<void>;
  render(
    text: string,
  ): Promise<{ pcm: Float32Array | number[]; sampleRate: number; lowpass?: number } | null>;
}
export function serveSynthesisWorker(
  scope: WorkerScope<SynthesisRequest, SynthesisReply>,
): () => void {
  let loaded: Promise<Engine> | null = null;
  // Each client owns one engine configuration and sends only one request at a time.
  async function receive(data: SynthesisRequest): Promise<void> {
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
        const sample = pcm[i];
        if (sample === undefined || !Number.isFinite(sample))
          throw new Error("Invalid speech sample");
        const bucket = Math.min(255, Math.floor((i / pcm.length) * 256));
        const previous = buckets[bucket];
        if (previous === undefined)
          throw new RangeError(`Speech energy bucket ${String(bucket)} is missing`);
        buckets[bucket] = previous + Math.abs(sample);
      }
      const total = buckets.reduce((sum, value) => sum + value, 0);
      const energy = new Float32Array(257);
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        const bucket = buckets[i];
        if (bucket === undefined)
          throw new RangeError(`Speech energy bucket ${String(i)} is missing`);
        sum += bucket;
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
  return scope.onMessage((data) => {
    receive(data).catch((error: unknown) => {
      // A failed response post must reach the worker error channel unchanged.
      queueMicrotask(() => {
        throw error;
      });
    });
  });
}
