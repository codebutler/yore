import { browserAudioMedia } from "./media/browser.ts";
import type { AudioMediaFactory, AudioMediaPeer, MediaEvent } from "./media-contract.ts";
export type Dispose = () => void;
export interface AudioMedia {
  source(value: string | null): void;
  readonly currentTime: number;
  readonly duration: number;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  /** Output gain, 0 (silent) to 1 (as decoded); it carries over to a new source. */
  volume: number;
  onLoadedMetadata(handler: () => void): Dispose;
  onTimeUpdate(handler: () => void): Dispose;
  onEnded(handler: () => void): Dispose;
  onError(handler: (error: unknown) => void): Dispose;
  dispose(): Promise<void>;
}
let factory: AudioMediaFactory = browserAudioMedia;
export function bindAudioMedia(create: AudioMediaFactory) {
  if (factory !== browserAudioMedia) throw new Error("Audio media host already bound");
  factory = create;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (factory === create) factory = browserAudioMedia;
  };
}
interface MediaSession {
  owners: Set<() => Promise<void>>;
  retiring: Set<Promise<void>>;
  errors: unknown[];
  closing: boolean;
}
let session: MediaSession | null = null;
export function beginAudioMediaSession() {
  if (session) throw new Error("Audio media session already bound");
  const owner: MediaSession = {
    owners: new Set(),
    retiring: new Set(),
    errors: [],
    closing: false,
  };
  session = owner;
  let disposal: Promise<void> | null = null;
  return () => {
    if (disposal) return disposal;
    owner.closing = true;
    disposal = Promise.resolve().then(async () => {
      try {
        for (const stop of owner.owners) void stop().catch(() => {});
        await Promise.all(owner.retiring);
        if (owner.errors.length)
          throw new AggregateError(owner.errors, "Audio media session cleanup failed");
      } finally {
        if (session === owner) session = null;
      }
    });
    return disposal;
  };
}

/** Shared source generations, transport admission, events and retirement for both hosts. */
export function createAudioMedia(): AudioMedia {
  const owner = session,
    create = factory;
  if (owner?.closing) throw new Error("Audio media session closing");
  let peer: AudioMediaPeer | null = null;
  let revision = 0,
    playRevision = 0;
  let disposed = false;
  let failure: { error: unknown } | null = null;
  let disposal: Promise<void> | null = null;
  let volume = 1;
  const retiring = new Set<Promise<void>>(),
    errors: unknown[] = [];
  const listeners = new Map<MediaEvent, Set<() => void>>();
  const errorListeners = new Set<(error: unknown) => void>();
  function alive() {
    if (disposed) throw new Error("Audio media disposed");
  }
  function on(event: MediaEvent, handler: () => void) {
    alive();
    const set = listeners.get(event) ?? new Set();
    listeners.set(event, set);
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }
  function retire(current: AudioMediaPeer | null) {
    if (!current) return;
    // Stop synchronously; await native decoder retirement independently.
    let pending: Promise<void>;
    try {
      pending = Promise.resolve(current.dispose());
    } catch (error) {
      pending = Promise.reject(error);
    }
    const observed = pending.catch((error) => {
      errors.push(error);
    });
    retiring.add(observed);
    void observed.then(() => retiring.delete(observed));
  }
  function dispose() {
    if (disposal) return disposal;
    disposed = true;
    revision++;
    playRevision++;
    owner?.owners.delete(dispose);
    const current = peer;
    peer = null;
    listeners.clear();
    errorListeners.clear();
    retire(current);
    disposal = Promise.all(retiring).then(() => {
      if (errors.length) throw new AggregateError(errors, "Audio media cleanup failed");
    });
    if (owner) {
      const observed = disposal.catch((error) => {
        owner.errors.push(error);
      });
      owner.retiring.add(observed);
      void observed.then(() => owner.retiring.delete(observed));
    }
    return disposal;
  }
  owner?.owners.add(dispose);
  return {
    source(value) {
      alive();
      const generation = ++revision;
      playRevision++;
      const previous = peer;
      peer = null;
      failure = null;
      retire(previous);
      if (!value) return;
      let installing = true;
      const dispatch = (callback: () => void) => {
        if (installing) queueMicrotask(callback);
        else callback();
      };
      const acquired = create(
        value,
        (event) =>
          dispatch(() => {
            if (disposed || generation !== revision) return;
            for (const callback of Array.from(listeners.get(event) ?? [])) {
              if (disposed || generation !== revision) return;
              callback();
            }
          }),
        (error) =>
          dispatch(() => {
            if (disposed || generation !== revision) return;
            failure = { error };
            playRevision++;
            for (const callback of Array.from(errorListeners)) {
              if (disposed || generation !== revision) return;
              callback(error);
            }
          }),
      );
      installing = false;
      if (disposed || generation !== revision) retire(acquired);
      else {
        peer = acquired;
        if (volume !== 1) acquired.setVolume(volume);
      }
    },
    get currentTime() {
      return peer?.currentTime ?? 0;
    },
    get duration() {
      return peer?.duration ?? 0;
    },
    get volume() {
      return volume;
    },
    set volume(value) {
      alive();
      if (!Number.isFinite(value)) throw new RangeError("Invalid volume");
      volume = Math.min(1, Math.max(0, value));
      peer?.setVolume(volume);
    },
    async play() {
      alive();
      if (failure) throw failure.error;
      const current = peer,
        generation = ++playRevision;
      if (!current) throw new Error("No audio source");
      await current.play();
      if (disposed || current !== peer || generation !== playRevision)
        throw new DOMException("Playback cancelled", "AbortError");
    },
    pause() {
      alive();
      playRevision++;
      peer?.pause();
    },
    seek(seconds) {
      alive();
      if (!Number.isFinite(seconds)) throw new RangeError("Invalid seek time");
      peer?.seek(Math.max(0, seconds));
    },
    onLoadedMetadata: (handler) => on("metadata", handler),
    onTimeUpdate: (handler) => on("time", handler),
    onEnded: (handler) => on("ended", handler),
    onError(handler) {
      alive();
      errorListeners.add(handler);
      return () => {
        errorListeners.delete(handler);
      };
    },
    dispose,
  };
}
