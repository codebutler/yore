import { requiredValue as checkedInvariant } from "../../required-value.ts";
import { PcmProducer } from "./producer.ts";
import type { AudioMediaFactory } from "../../media-contract.ts";
import type { createAudioOutput } from "./output.ts";
import { blobFile, fileBlobAt } from "../../blob-files.ts";
import { createAudioDecoder, type AudioDecoder } from "./decoder-client.ts";

function isAbortFailure(error: unknown): boolean {
  return (
    ((typeof error === "object" && error !== null) || typeof error === "function") &&
    "name" in error &&
    error.name === "AbortError"
  );
}

export function nativeAudioMedia(
  host: ReturnType<typeof createAudioOutput>,
  assets: { read(path: string, signal?: AbortSignal): Promise<Uint8Array> },
  /** Decodes elsewhere than in a worker of this process, also the file at a
   *  path (linux/apart.ts). */
  openApart?: (source: ArrayBuffer | string) => AudioDecoder,
): AudioMediaFactory {
  return (source, emit, fail) => {
    const abort = new AbortController();
    let decoder: AudioDecoder | null = null;
    let player: ReturnType<typeof host.createPlayer> | null = null;
    let producer: PcmProducer | null = null;
    let unsubscribe: (() => void) | null = null;
    let disposed = false,
      playing = false,
      reading = false;
    let revision = 0,
      position = 0,
      duration = 0,
      sampleRate = 0,
      base = 0,
      submitted = 0;
    let seekRevision = 0;
    let eof = false;
    let volume = 1;
    // Varispeed: the decoded frames are handed to the output at a scaled
    // rate, so the pitch follows the speed.
    let speed = 1;
    let outputRate = 0;
    let seekTask: Promise<void> = Promise.resolve();
    let disposal: Promise<void> | null = null;
    const isDisposed = () => disposed;
    const currentPlayer = () => (playing ? player : null);
    const read = async (): Promise<ArrayBuffer> => {
      const protocol = /^[a-z][a-z0-9+.-]*:/i.test(source) ? new URL(source).protocol : null;
      if (protocol === null || protocol === "http:" || protocol === "https:")
        return (await assets.read(source, abort.signal)).slice().buffer;
      if (protocol !== "blob:" && protocol !== "data:")
        throw new Error("Unsupported audio source protocol");
      const response = await fetch(source, { signal: abort.signal });
      if (!response.ok) throw new Error(`Read audio source: HTTP ${String(response.status)}`);
      return response.arrayBuffer();
    };
    const ready = (async () => {
      const blob = fileBlobAt(source);
      const file = blob && blobFile(blob);
      const open =
        openApart && file
          ? () => openApart(file)
          : await read().then((bytes) => () => (openApart ?? createAudioDecoder)(bytes));
      if (isDisposed()) return;
      decoder = open();
      const format = await decoder.ready;
      if (isDisposed()) return;
      duration = format.duration;
      sampleRate = format.sampleRate;
      position = Math.min(position, duration);
      emit("metadata");
    })();
    void ready.catch((error: unknown) => {
      if (!disposed) fail(error);
    });
    function updatePosition() {
      if (player)
        position = Math.min(duration, base + (submitted - player.queuedFrames()) / sampleRate);
    }
    function pause() {
      revision++;
      playing = false;
      const errors: unknown[] = [];
      try {
        updatePosition();
      } catch (error) {
        errors.push(error);
      }
      const current = producer;
      producer = null;
      player = null;
      try {
        current?.close();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Audio pause cleanup failed");
    }
    function failed(error: unknown) {
      try {
        pause();
      } catch (cleanup) {
        error = new AggregateError([error, cleanup], "Audio playback and cleanup failed");
      }
      fail(error);
    }
    function tick() {
      if (!playing || !player || !decoder) return;
      try {
        updatePosition();
        emit("time");
        const livePlayer = currentPlayer();
        if (!livePlayer) return;
        const queued = livePlayer.queuedFrames();
        if (eof) {
          if (producer?.pump()) {
            pause();
            position = duration;
            const generation = revision;
            emit("time");
            if (!disposed && revision === generation) emit("ended");
          }
          return;
        }
        if (reading || queued >= sampleRate / 5) return;
        reading = true;
        const generation = revision,
          target = livePlayer;
        void decoder
          .read(4096)
          .then((channels) => {
            if (disposed || generation !== revision || player !== target) return;
            const count = channels[0]?.length ?? 0;
            if (!count) {
              eof = true;
              const currentProducer = producer;
              if (!currentProducer) throw new Error("Playing audio has no PCM producer");
              currentProducer.finish();
              return;
            }
            if (volume !== 1)
              for (const channel of channels)
                for (let i = 0; i < channel.length; i++)
                  channel[i] = checkedInvariant(channel[i], "required channel[i]") * volume;
            target.play(outputRate, channels);
            submitted += count;
          })
          .catch((error: unknown) => {
            if (!disposed && generation === revision) failed(error);
          })
          .finally(() => {
            reading = false;
          });
      } catch (error) {
        failed(error);
      }
    }
    async function play() {
      if (disposed) throw new Error("Audio media disposed");
      if (playing) return;
      const generation = ++revision;
      await ready;
      await seekTask;
      if (isDisposed() || generation !== revision)
        throw new DOMException("Playback cancelled", "AbortError");
      if (!decoder) throw new Error("Audio decoder unavailable");
      if (position >= duration) position = 0;
      await decoder.seek(position);
      if (isDisposed() || generation !== revision)
        throw new DOMException("Playback cancelled", "AbortError");
      player = host.createPlayer();
      outputRate = Math.max(4000, Math.min(192000, Math.round(sampleRate * speed)));
      base = position;
      submitted = 0;
      eof = false;
      producer = new PcmProducer(player, () => {
        unsubscribe?.();
        unsubscribe = null;
      });
      playing = true;
      unsubscribe = host.subscribe(tick);
      tick();
    }
    return {
      get currentTime() {
        updatePosition();
        return position;
      },
      get duration() {
        return duration;
      },
      play,
      pause,
      // Applies from the next decoded block (a fifth of a second is queued).
      setVolume(value) {
        volume = value;
      },
      // A new speed takes a new output stream: the queue drains at the old one.
      setPlaybackRate(value) {
        if (disposed) throw new Error("Audio media disposed");
        if (value === speed) return;
        speed = value;
        if (!playing) return;
        pause();
        void play().catch((error: unknown) => {
          if (!disposed && !isAbortFailure(error)) failed(error);
        });
      },
      seek(seconds) {
        if (disposed) throw new Error("Audio media disposed");
        const resume = playing;
        pause();
        position = Math.max(0, Math.min(duration || seconds, seconds));
        const generation = ++seekRevision;
        seekTask = ready.then(async () => {
          if (disposed || generation !== seekRevision) return;
          position = Math.min(position, duration);
          await decoder?.seek(position);
        });
        void seekTask.catch((error: unknown) => {
          if (!disposed && generation === seekRevision) failed(error);
        });
        emit("time");
        if (resume)
          void play().catch((error: unknown) => {
            if (!disposed && !isAbortFailure(error)) failed(error);
          });
      },
      dispose() {
        if (disposal) return disposal;
        disposed = true;
        abort.abort();
        const errors: unknown[] = [];
        try {
          pause();
        } catch (error) {
          errors.push(error);
        }
        disposal = (async () => {
          await ready.catch(() => {});
          try {
            await decoder?.dispose();
          } catch (error) {
            errors.push(error);
          }
          if (errors.length) throw new AggregateError(errors, "Audio media disposal failed");
        })();
        return disposal;
      },
    };
  };
}
