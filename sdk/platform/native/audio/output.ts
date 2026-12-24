import { PcmProducer } from "./producer.ts";
import { AudioHistory, nativeAudioAnalysis } from "./analysis.ts";
import { NoSoundOutputError, type AudioHost } from "../../audio-host.ts";
import { systemSoundHost } from "../../system-sound.ts";
import type { PcmClip } from "../../audio-host.ts";

export interface AudioDriver {
  ensure(): void;
  /** Looks for the computer's sound system anew, at the next `open`: the last
   *  one found nothing to play on. Nothing happens while a stream is open. */
  renew(): void;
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

/** For how many seconds a computer that had no sound output is taken to have
 *  none, at first and at most. To look anew starts the sound system again, so
 *  a game that goes on asking waits longer each time; one who presses Play now
 *  and then does not. */
const NONE_FOR = 2;
const NONE_FOR_MOST = 30;
/** For how many seconds after the last try the system is asked to tell of an
 *  output: longer than the longest pause between two tries. */
const FOLLOWED_FOR = 60;

/** SDL owns consumption on its audio thread. Finite clips are queued in full; the desktop pump only retires drained owners. */
/** A native audio output: SDL streams the device consumes on its own
 *  thread, fed by players the host pumps (createAudioOutput). */
export type NativeAudioOutput = ReturnType<typeof createAudioOutput>;

export function createAudioOutput(driver: AudioDriver, now = () => performance.now() / 1000) {
  let disposed = false;
  let started = false;
  let gain = 1;
  const epoch = now();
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
  // Told when the output goes from no players to one: a host with no loop
  // of its own starts pumping then (pacer.ts).
  const busyListeners = new Set<() => void>();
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
  /** While there is no output: why, for how long that is the answer, and until
   *  when. It is one for all that plays here. */
  let none: { readonly error: unknown; readonly lasts: number; readonly until: number } | null =
    null;
  const waiting = new Set<() => void>();
  let looking: ReturnType<typeof setTimeout> | null = null;
  let unfollow: (() => void) | null = null;
  let following: ReturnType<typeof setTimeout> | null = null;
  function known() {
    if (none && now() < none.until) throw none.error;
  }
  function missed(error: unknown): never {
    if (!(error instanceof NoSoundOutputError)) throw error;
    if (!none) console.warn("[audio] there is no sound output:", error.cause ?? "");
    const goesOnAsking = none && now() < none.until + NONE_FOR;
    const lasts = none && goesOnAsking ? Math.min(none.lasts * 2, NONE_FOR_MOST) : NONE_FOR;
    none = { error, lasts, until: now() + lasts };
    follow();
    schedule();
    throw error;
  }
  function open(rate: number, channels: number): number {
    known();
    if (none) driver.renew();
    let handle: number;
    try {
      handle = driver.open(rate, channels);
    } catch (error) {
      missed(error);
    }
    if (none) {
      none = null;
      rest();
      // The sound that found it is played first.
      for (const listener of waiting) queueMicrotask(listener);
      waiting.clear();
    }
    return handle;
  }
  function rest() {
    if (looking !== null) clearTimeout(looking);
    looking = null;
    stopFollowing();
  }
  function stopFollowing() {
    if (following !== null) clearTimeout(following);
    following = null;
    unfollow?.();
    unfollow = null;
  }
  /** The system tells when an output comes, where it can (Linux). To follow it
   *  costs a program of its own, so not for one who gave up. */
  function follow() {
    if (following !== null) clearTimeout(following);
    following = setTimeout(stopFollowing, FOLLOWED_FOR * 1000);
    let had = false;
    unfollow ??=
      systemSoundHost()?.subscribeDevices(() => {
        const has = !!systemSoundHost()?.devices()?.outputs.length;
        if (has && !had) lookAgain();
        had = has;
      }) ?? null;
  }
  function schedule() {
    if (looking !== null) clearTimeout(looking);
    looking =
      waiting.size && none
        ? setTimeout(look, Math.ceil(Math.max(0, none.until - now()) * 1000))
        : null;
  }
  /** Looks for whoever waits, with a stream that plays nothing. */
  function look() {
    looking = null;
    if (disposed || !none || !waiting.size) return;
    // A timer may be a little early.
    if (now() < none.until) {
      schedule();
      return;
    }
    try {
      driver.close(open(48000, 1));
    } catch (error) {
      if (!(error instanceof NoSoundOutputError)) console.error("[audio] no output:", error);
    }
  }
  /** There may be an output now: the next sound asks for it at once, and if it
   *  is not ready yet, soon after. */
  function lookAgain() {
    if (!none) return;
    none = { ...none, lasts: NONE_FOR / 2, until: now() };
    schedule();
  }
  function ensure() {
    alive();
    if (started) return;
    known();
    try {
      driver.ensure();
    } catch (error) {
      missed(error);
    }
    started = true;
  }
  function createPlayer(queueSeconds = 2) {
    alive();
    if (players.size >= 64) throw new Error("Native audio stream capacity exceeded");
    let closed = false;
    const owner = { handle: 0, rate: 0, channels: 0, history: new AudioHistory(), close };
    players.add(owner);
    if (players.size === 1) for (const listener of busyListeners) listener();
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
        if (frames > rate * queueSeconds || channels.some((channel) => channel.length !== frames))
          throw new RangeError("Invalid PCM frame count");
        if (!frames) return;
        const data = new Float32Array(frames * channels.length);
        for (let c = 0; c < channels.length; c++) {
          const channel = channels[c];
          if (!channel) throw new RangeError("PCM channel is missing");
          for (let f = 0; f < frames; f++) {
            const sample = channel[f];
            if (sample === undefined)
              throw new RangeError("PCM channel is shorter than its declared frame count");
            if (!Number.isFinite(sample)) throw new RangeError("PCM contains a non-finite sample");
            data[f * channels.length + c] = Math.max(-1, Math.min(1, sample));
          }
        }
        ensure();
        if (!owner.handle) {
          const handle = open(rate, channels.length);
          try {
            driver.gain(handle, gain);
          } catch (error) {
            failAfterCleanup(error, () => {
              driver.close(handle);
            });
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
        if (queued + data.byteLength > rate * channels.length * 4 * queueSeconds)
          throw new Error("Native PCM queue exceeds two seconds");
        driver.put(owner.handle, data);
        owner.history.write(data, rate, channels.length, queued / (4 * channels.length), now());
      },
    };
  }
  function playPcm({ sampleRate, data, at }: PcmClip) {
    alive();
    if (
      !Number.isFinite(at) ||
      !Number.isInteger(sampleRate) ||
      sampleRate < 4000 ||
      sampleRate > 192000
    )
      throw new RangeError("Invalid finite PCM format or start time");
    const delay = Math.ceil(Math.max(0, at - host.time) * sampleRate);
    if (delay + data.length > sampleRate * 30)
      throw new RangeError("Finite PCM exceeds thirty seconds");
    if (!data.length) return;
    // Streaming players retain their two-second queue limit. A finite clip has
    // a known end and a separate thirty-second bound, including scheduled silence.
    const player = createPlayer(30);
    const producer = new PcmProducer(
      player,
      () => tones.delete(tick),
      () => now() * 1000,
    );
    const tick = () => {
      try {
        producer.pump();
      } catch (error) {
        failAfterCleanup(error, () => {
          producer.close();
        });
      }
    };
    try {
      let samples = data;
      if (delay) {
        samples = new Float32Array(delay + data.length);
        samples.set(data, delay);
      }
      player.play(sampleRate, [samples]);
      producer.finish();
      tones.add(tick);
    } catch (error) {
      failAfterCleanup(error, () => {
        producer.close();
      });
    }
  }
  const host: Omit<AudioHost, "createPlayer"> & {
    /** There may be an output now: the next sound asks for it at once. */
    lookAgain(): void;
    createPlayer: () => ReturnType<typeof createPlayer>;
    subscribe(callback: () => void): () => void;
    /** Calls `callback` whenever the output goes from no players to one;
     *  `resources` is 0 again once every player has closed. */
    whenBusy(callback: () => void): () => void;
    pump(): void;
    dispose(): void;
    readonly resources: number;
    readonly queuedBytes: number;
    readonly gains: number[];
  } = {
    ensure() {
      // Getting ready is no sound yet: one with nothing to play it on says so
      // when it is played.
      try {
        ensure();
      } catch (error) {
        if (!(error instanceof NoSoundOutputError)) throw error;
      }
    },
    analysis,
    subscribe(callback) {
      alive();
      consumers.add(callback);
      return () => {
        consumers.delete(callback);
      };
    },
    whenBusy(callback) {
      alive();
      busyListeners.add(callback);
      return () => {
        busyListeners.delete(callback);
      };
    },
    playPcm,
    createPlayer: () => createPlayer(),
    whenOutput(listener: () => void) {
      alive();
      // One of its own: the same listener may wait twice.
      let over = false;
      const heard = () => {
        if (!over) listener();
      };
      waiting.add(heard);
      schedule();
      return () => {
        over = true;
        if (waiting.delete(heard)) schedule();
      };
    },
    lookAgain,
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
      return started ? now() - epoch : 0;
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
      busyListeners.clear();
      waiting.clear();
      rest();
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
