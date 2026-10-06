import { AudioHistory, nativeAudioAnalysis } from "./analysis.ts";
import type { AudioHost } from "../../audio-host.ts";
import type { SystemToneOptions } from "../../audio.ts";

export interface AudioDriver {
  ensure(): void;
  open(rate: number, channels: number): number;
  format(stream: number, rate: number, channels: number): void;
  put(stream: number, data: Float32Array): void;
  queued(stream: number): number;
  gain(stream: number, value: number): void;
  readGain(stream: number): number;
  flush(stream: number): void;
  close(stream: number): void;
  dispose(): void;
}

/** SDL owns consumption on its audio thread. The desktop pump feeds bounded tone chunks. */
export function createAudioOutput(driver: AudioDriver, now = () => performance.now() / 1000) {
  let disposed = false;
  let started = false;
  let gain = 1;
  const epoch = performance.now();
  const players = new Set<{
    close(): void;
    handle: number;
    rate: number;
    channels: number;
    history: AudioHistory;
  }>();
  const analysis = nativeAudioAnalysis((samples, time) => {
    alive();
    let active = false;
    for (const owner of players)
      if (owner.handle) {
        active = true;
        owner.history.addTo(
          samples,
          driver.queued(owner.handle) / (4 * owner.channels),
          time,
          driver.readGain(owner.handle),
        );
      }
    return active;
  }, now);
  const tones = new Set<() => void>();
  const consumers = new Set<() => void>();
  function alive() {
    if (disposed) throw new Error("Native audio disposed");
  }
  function failAfterCleanup(error: unknown, cleanup: () => void): never {
    try {
      cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Audio operation and cleanup failed");
    }
    throw error;
  }
  function ensure() {
    alive();
    if (!started) {
      driver.ensure();
      started = true;
    }
  }
  function createPlayer() {
    alive();
    if (players.size >= 64) throw new Error("Native audio stream capacity exceeded");
    let closed = false;
    const owner = { handle: 0, rate: 0, channels: 0, history: new AudioHistory(), close };
    players.add(owner);
    function close() {
      if (closed) return;
      closed = true;
      players.delete(owner);
      owner.history.clear();
      analysis.invalidate();
      if (owner.handle) driver.close(owner.handle);
      owner.handle = 0;
    }
    return {
      owner,
      close,
      queuedFrames: () => (owner.handle ? driver.queued(owner.handle) / (4 * owner.channels) : 0),
      flush: () => {
        if (owner.handle) driver.flush(owner.handle);
      },
      play(rate: number, channels: Float32Array<ArrayBuffer>[]) {
        alive();
        if (closed) throw new Error("PCM player closed");
        const frames = channels[0]?.length ?? 0;
        if (
          !Number.isInteger(rate) ||
          rate < 4000 ||
          rate > 192000 ||
          channels.length < 1 ||
          channels.length > 8
        )
          throw new RangeError("Invalid PCM format");
        if (frames > rate * 2 || channels.some((channel) => channel.length !== frames))
          throw new RangeError("Invalid PCM frame count (maximum two seconds per write)");
        if (!frames) return;
        const data = new Float32Array(frames * channels.length);
        for (let c = 0; c < channels.length; c++)
          for (let f = 0; f < frames; f++) {
            const sample = channels[c][f];
            if (!Number.isFinite(sample)) throw new RangeError("PCM contains a non-finite sample");
            data[f * channels.length + c] = Math.max(-1, Math.min(1, sample));
          }
        ensure();
        if (!owner.handle) {
          const handle = driver.open(rate, channels.length);
          try {
            driver.gain(handle, gain);
          } catch (error) {
            failAfterCleanup(error, () => driver.close(handle));
          }
          owner.handle = handle;
          owner.rate = rate;
          owner.channels = channels.length;
        }
        const queued = driver.queued(owner.handle);
        if (rate !== owner.rate || channels.length !== owner.channels) {
          if (queued) throw new Error("Drain PCM before changing its format");
          driver.format(owner.handle, rate, channels.length);
          owner.rate = rate;
          owner.channels = channels.length;
        }
        if (queued + data.byteLength > rate * channels.length * 4 * 2)
          throw new Error("Native PCM queue exceeds two seconds");
        driver.put(owner.handle, data);
        owner.history.write(data, rate, channels.length, queued / (4 * channels.length), now());
      },
    };
  }
  function tone(options: SystemToneOptions) {
    alive();
    const { frequency, duration, volume, waveform, decay } = options;
    const delay = options.delay ?? 0;
    const end = options.endFrequency ?? frequency;
    if (
      ![frequency, end, duration, volume, decay, delay].every(Number.isFinite) ||
      frequency <= 0 ||
      end <= 0 ||
      frequency >= 24000 ||
      end >= 24000 ||
      duration < 0 ||
      decay < 0 ||
      delay < 0 ||
      volume < 0 ||
      volume > 1 ||
      !["sine", "square", "sawtooth", "triangle"].includes(waveform)
    )
      throw new RangeError("Invalid system tone");
    const length = decay > 0 ? 0.004 + decay + 0.02 : duration;
    if (length + delay > 30) throw new RangeError("System tone exceeds thirty seconds");
    if (!length) return;
    ensure();
    const player = createPlayer();
    // Open through the same PCM path, then own a bounded producer until drained.
    let index = 0,
      phase = 0,
      drainedAt: number | null = null;
    const count = Math.ceil((delay + length) * 48000);
    const owner = player.owner;
    const tick = () => {
      try {
        const queued = owner.handle ? driver.queued(owner.handle) : 0;
        if (index >= count) {
          if (queued) {
            drainedAt = null;
            return;
          }
          drainedAt ??= performance.now();
          // Allow the final device quantum to play before destroying its logical device.
          if (performance.now() - drainedAt >= 100) {
            tones.delete(tick);
            player.close();
          }
          return;
        }
        if (queued >= 4800 * 4) return;
        const data = new Float32Array(Math.min(2048, count - index));
        for (let f = 0; f < data.length; f++, index++) {
          const t = index / 48000 - delay;
          if (t < 0) continue;
          const hz = frequency * Math.pow(end / frequency, Math.min(t / length, 1));
          const p = phase % 1;
          const wave =
            waveform === "sine"
              ? Math.sin(2 * Math.PI * p)
              : waveform === "square"
                ? p < 0.5
                  ? 1
                  : -1
                : waveform === "triangle"
                  ? 1 - 4 * Math.abs(p - 0.5)
                  : 2 * p - 1;
          let amplitude = volume;
          if (decay > 0)
            amplitude =
              t < 0.004
                ? 0.0001 * Math.pow(Math.max(volume, 0.0001) / 0.0001, t / 0.004)
                : Math.max(volume, 0.0001) *
                  Math.pow(0.0001 / Math.max(volume, 0.0001), Math.min((t - 0.004) / decay, 1));
          data[f] = volume === 0 ? 0 : wave * amplitude;
          phase += hz / 48000;
        }
        player.play(48000, [data]);
        if (index >= count) driver.flush(owner.handle);
      } catch (error) {
        tones.delete(tick);
        failAfterCleanup(error, player.close);
      }
    };
    tones.add(tick);
    tick();
  }
  const host: Omit<AudioHost, "createPlayer"> & {
    createPlayer: typeof createPlayer;
    subscribe(callback: () => void): () => void;
    pump(): void;
    dispose(): void;
    readonly resources: number;
    readonly queuedBytes: number;
    readonly gains: number[];
  } = {
    ensure,
    analysis,
    subscribe(callback) {
      alive();
      consumers.add(callback);
      return () => {
        consumers.delete(callback);
      };
    },
    tone,
    createPlayer,
    setGain(value) {
      alive();
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError("Invalid gain");
      const failures: unknown[] = [];
      for (const player of players)
        if (player.handle) {
          try {
            driver.gain(player.handle, value);
          } catch (error) {
            failures.push(error);
          }
        }
      analysis.invalidate();
      if (failures.length) throw new AggregateError(failures, "Native gain update failed");
      gain = value;
    },
    pump() {
      alive();
      for (const tick of tones) tick();
      for (const tick of consumers) tick();
    },
    get state() {
      return disposed ? "closed" : started ? "running" : null;
    },
    get time() {
      return started ? (performance.now() - epoch) / 1000 : 0;
    },
    get sampleRate() {
      return started ? 48000 : 0;
    },
    get queuedBytes() {
      return [...players].reduce((total, p) => total + (p.handle ? driver.queued(p.handle) : 0), 0);
    },
    get gains() {
      return [...players].filter((p) => p.handle).map((p) => driver.readGain(p.handle));
    },
    get resources() {
      return players.size;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      tones.clear();
      consumers.clear();
      const failures: unknown[] = [];
      for (const player of players) {
        try {
          player.close();
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        driver.dispose();
      } catch (error) {
        failures.push(error);
      }
      if (failures.length) throw new AggregateError(failures, "Native audio disposal failed");
    },
  };
  return host;
}
