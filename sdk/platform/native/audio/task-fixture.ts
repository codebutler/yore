// Deterministic graph task used by the host-lifetime regression suite.
import { promiseFrom } from "../../../std/promise.ts";
import { getAudioCtx, getMasterGain } from "../../web-audio.ts";
import { setMasterGainValue } from "../../audio.ts";
import { readAudioAsset } from "../../audio-assets.ts";
import type { AudioTaskDefinition } from "../../audio-task.ts";
export async function create(options: {
  fail?: boolean;
  initialMasterGain?: number;
  delay?: number;
  failDispose?: boolean;
  asset?: string;
  pendingDownload?: SharedArrayBuffer;
}): Promise<AudioTaskDefinition> {
  if (options.delay) await new Promise((resolve) => setTimeout(resolve, options.delay));
  if (options.asset) await readAudioAsset(options.asset);
  if (options.pendingDownload) {
    const started = new Int32Array(options.pendingDownload);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      Atomics.store(started, 0, 1);
      Atomics.notify(started, 0);
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener(
          "abort",
          () => {
            // AbortSignal.reason may be any value; preserve the cancellation reason exactly.
            // oxlint-disable-next-line typescript/prefer-promise-reject-errors
            reject(signal.reason);
          },
          {
            once: true,
          },
        );
      });
    };
    try {
      await readAudioAsset("https://audio-test.invalid/pending");
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  if (options.fail) throw new Error("fixture initialization failed");
  if (options.initialMasterGain !== undefined) setMasterGainValue(options.initialMasterGain);
  const context = getAudioCtx(),
    master = getMasterGain();
  if (!context || !master) throw new Error("Audio task fixture requires a bound graph");
  const oscillator = context.createOscillator();
  oscillator.frequency.value = 440;
  oscillator.connect(master);
  oscillator.start();
  return {
    call(method, args) {
      return promiseFrom(() => {
        if (method === "gain") master.gain.value = args[0] as number;
        else if (method === "fail") throw new Error("fixture command failed");
        return context.currentTime;
      });
    },
    snapshot: () => context.currentTime,
    dispose() {
      return promiseFrom(() => {
        oscillator.stop();
        oscillator.disconnect();
        if (options.failDispose) throw new Error("fixture disposal failed");
      });
    },
  };
}
