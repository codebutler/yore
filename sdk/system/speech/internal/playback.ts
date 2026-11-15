import type { SpeechAudio, SpeechPlayback } from "../../../platform/speech.ts";
import type { createSynthesis } from "./synthesis.ts";

export function createSpeechPlayback(
  audio: SpeechAudio,
  synthesis: ReturnType<typeof createSynthesis>,
) {
  let disposed = false;
  const isDisposed = () => disposed;
  // Preserve a platform implementation's completion, even when its public callback result is ignored.
  const retirement: { dispose(): unknown } = audio;
  let disposal: Promise<void> | null = null;
  let active: { finish(value: boolean, error?: { value: unknown }): void } | null = null;
  let playback: SpeechPlayback | null = null;
  let energy: Float32Array | null = null;
  function stop() {
    active?.finish(false);
  }
  return {
    stop,
    async speak(
      text: string,
      engine: string,
      rate: number,
      options: {
        onPrepare?: () => void;
        onStart?: (duration: number) => void;
        onEnd?: () => void;
      } = {},
    ): Promise<boolean> {
      if (disposed) throw new Error("Voice disposed");
      stop();
      // An onEnd handler may itself start a replacement utterance.
      if (active || isDisposed()) return false;
      return new Promise<boolean>((resolve, reject) => {
        let done = false;
        const isDone = () => done;
        let owned: SpeechPlayback | null = null;
        const operation = {
          finish(value: boolean, failure?: { value: unknown }) {
            if (isDone()) return;
            done = true;
            if (active === operation) {
              active = null;
              playback = null;
              energy = null;
            }
            const errors: unknown[] = failure ? [failure.value] : [];
            for (const clean of [
              () => {
                synthesis.cancel();
              },
              () => owned?.stop(),
              () => owned?.disconnect(),
              () => options.onEnd?.(),
            ]) {
              try {
                clean();
              } catch (error) {
                errors.push(error);
              }
            }
            if (errors.length)
              // Propagate the original acquired failure; wrapping would change error identity.
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors
              reject(
                errors.length === 1
                  ? errors[0]
                  : new AggregateError(errors, "Speech cleanup failed"),
              );
            else resolve(value);
          },
        };
        active = operation;
        void (async () => {
          try {
            options.onPrepare?.();
            if (isDone()) return;
            const samples = await synthesis.render(engine, text);
            if (isDone()) return;
            if (!samples) {
              operation.finish(false);
              return;
            }
            await audio.resume();
            if (isDone()) return;
            owned = audio.play(
              samples.pcm,
              samples.sampleRate,
              rate,
              samples.lowpass,
              () => {},
              () => {
                operation.finish(true);
              },
              (error) => {
                operation.finish(false, { value: error });
              },
            );
            if (isDone()) {
              owned.stop();
              owned.disconnect();
              return;
            }
            playback = owned;
            energy = samples.energy;
            options.onStart?.(owned.duration);
          } catch (error) {
            operation.finish(false, { value: error });
          }
        })();
      });
    },
    unlock: () => {
      if (!disposed) audio.unlock();
    },
    isSpeaking: () => playback !== null,
    getWaveform: () => (disposed ? null : audio.waveform()),
    progress() {
      if (!playback) return 1;
      const t = Math.max(
        0,
        Math.min(1, (audio.currentTime() - playback.startedAt) / playback.duration),
      );
      if (!energy) return t;
      const x = t * 256,
        index = Math.min(255, Math.floor(x));
      const left = energy[index];
      const right = energy[index + 1];
      if (left === undefined || right === undefined) return t;
      return left + (right - left) * (x - index);
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      // Publish disposal before callbacks can reenter it.
      disposal = Promise.resolve().then(async () => {
        const results = await Promise.allSettled([
          synthesis.dispose(),
          Promise.resolve().then(() => retirement.dispose()),
        ]);
        const failures = results
          .filter((result) => result.status === "rejected")
          .map((result): unknown => result.reason);
        if (failures.length) throw new AggregateError(failures, "Voice disposal failed");
      });
      stop();
      return disposal;
    },
  };
}
