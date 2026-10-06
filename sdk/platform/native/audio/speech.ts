import type { SpeechAudio, SpeechPlayback } from "../../speech.ts";
import type { createAudioOutput } from "./output.ts";

/** SDL stream consumption, driven by the existing desktop pump. */
export function createNativeSpeechAudio(host: ReturnType<typeof createAudioOutput>): SpeechAudio {
  let disposed = false;
  let active: SpeechPlayback | null = null;
  let wave: (() => Uint8Array) | null = null;
  let position = 0;
  return {
    state: () => (disposed ? "closed" : host.state),
    currentTime: () => position,
    waveform: () => wave?.() ?? null,
    async resume() {
      if (disposed) throw new Error("Speech audio disposed");
      host.ensure();
    },
    unlock() {
      if (!disposed) host.ensure();
    },
    play(pcm, sampleRate, rate, lowpass, onStart, onEnded, onError) {
      if (disposed) throw new Error("Speech audio disposed");
      active?.stop();
      const player = host.createPlayer();
      const outputRate = Math.round(sampleRate * rate);
      const duration = pcm.length / outputRate;
      let index = 0,
        consumed = 0;
      let stopped = false;
      let drainedAt: number | null = null;
      let unsubscribe = () => {};
      const buffer = new Uint8Array(512);
      // Lowpass is realized before SDL's rate conversion, matching the source's
      // pitch-shifting rate contract. Keep filter history across bounded writes.
      const cutoff = Math.min(lowpass ?? outputRate / 2, outputRate * 0.499);
      const omega = (2 * Math.PI * cutoff) / outputRate;
      const cos = Math.cos(omega),
        alpha = Math.sin(omega) / (2 * Math.pow(10, 1 / 20));
      const b0 = (1 - cos) / 2 / (1 + alpha),
        b1 = 2 * b0;
      const a1 = (-2 * cos) / (1 + alpha),
        a2 = (1 - alpha) / (1 + alpha);
      let x1 = 0,
        x2 = 0,
        y1 = 0,
        y2 = 0;
      const playback: SpeechPlayback = {
        duration,
        startedAt: 0,
        stop() {
          if (stopped) return;
          stopped = true;
          unsubscribe();
          if (active === playback) {
            active = null;
            wave = null;
          }
          player.close();
        },
        disconnect() {
          playback.stop();
        },
      };
      position = 0;
      active = playback;
      wave = () => {
        for (let i = 0; i < buffer.length; i++) {
          const sample = pcm[consumed + i] ?? 0;
          buffer[i] = Math.round(128 + Math.max(-1, Math.min(1, sample)) * 127);
        }
        return buffer;
      };
      const tick = () => {
        if (stopped) return;
        try {
          const queued = player.queuedFrames();
          consumed = Math.max(consumed, Math.floor(index - queued));
          position = consumed / outputRate;
          if (index >= pcm.length) {
            if (queued) {
              drainedAt = null;
              return;
            }
            drainedAt ??= performance.now();
            // SDL reports input consumed, not the physical device's presentation
            // cursor. Preserve the final device quantum before closing the stream.
            if (performance.now() - drainedAt >= 100) {
              playback.stop();
              onEnded();
            }
            return;
          }
          if (queued >= outputRate / 10) return;
          const data = new Float32Array(Math.min(2048, pcm.length - index));
          for (let i = 0; i < data.length; i++, index++) {
            const x = pcm[index];
            const y = lowpass ? b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2 : x;
            x2 = x1;
            x1 = x;
            y2 = y1;
            y1 = y;
            data[i] = y;
          }
          player.play(outputRate, [data]);
          if (index === pcm.length) player.flush();
        } catch (error) {
          try {
            playback.stop();
          } catch (cleanup) {
            onError(new AggregateError([error, cleanup], "Speech output failed"));
            return;
          }
          onError(error);
        }
      };
      unsubscribe = host.subscribe(tick);
      tick();
      onStart(duration);
      return playback;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active?.stop();
    },
  };
}
