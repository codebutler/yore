// The system's FFmpeg decodes a file's sound on Linux (linux/ffmpeg/media.c,
// libyore-media.so). This module is loaded only in the native decoder worker;
// synchronous codec calls never run on the UI thread.
import { dirname, join } from "node:path";
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import type { NativeAudioDecoder } from "./decoder-protocol.ts";

const symbols = {
  yore_media_open: { args: ["buffer", "u64_fast"], returns: "ptr" },
  yore_media_open_file: { args: ["buffer"], returns: "ptr" },
  yore_media_error: { args: [], returns: "cstring" },
  yore_media_format: { args: ["ptr", "buffer"], returns: "void" },
  yore_media_read: { args: ["ptr", "buffer", "i32"], returns: "i32" },
  yore_media_seek: { args: ["ptr", "f64"], returns: "i32" },
  yore_media_close: { args: ["ptr"], returns: "void" },
} as const;

type Pointer = number;
interface Calls {
  yore_media_open(data: Uint8Array, bytes: number): Pointer | null;
  yore_media_open_file(path: Uint8Array): Pointer | null;
  yore_media_error(): unknown;
  yore_media_format(media: Pointer, out: Float64Array): void;
  yore_media_read(media: Pointer, out: Float32Array, frames: number): number;
  yore_media_seek(media: Pointer, seconds: number): number;
  yore_media_close(media: Pointer): void;
}

function library(): string {
  return process.env["YORE_MEDIA_LIBRARY"] ?? join(dirname(process.execPath), "libyore-media.so");
}

export function openAudioDecoder(bytes: Uint8Array<ArrayBuffer>): NativeAudioDecoder {
  // An empty array has no address to give.
  if (!bytes.length) throw new Error("Open audio file: it is empty");
  return open((calls) => calls.yore_media_open(bytes, bytes.length));
}

/** The same of the file at `path`, which is read as it plays. */
export function openAudioFileDecoder(path: string): NativeAudioDecoder {
  return open((calls) => calls.yore_media_open_file(new TextEncoder().encode(`${path}\0`)));
}

function open(begin: (calls: Calls) => Pointer | null): NativeAudioDecoder {
  const ffi = runtimeFFI as {
    dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  };
  const calls = ffi.dlopen(library(), symbols).symbols;
  const why = () => new Error(`Open audio file: ${String(calls.yore_media_error())}`);
  const media = begin(calls);
  if (!media) throw why();
  let closed = false;
  const [sampleRate = 0, channels = 0, duration = 0] = (() => {
    const out = new Float64Array(3);
    calls.yore_media_format(media, out);
    return out;
  })();
  const live = () => {
    if (closed) throw new Error("Audio decoder closed");
  };
  return {
    sampleRate,
    channels,
    duration,
    close() {
      if (closed) return;
      closed = true;
      calls.yore_media_close(media);
    },
    seek(seconds) {
      live();
      if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError("Invalid audio seek");
      const to = duration > 0 ? Math.min(duration, seconds) : seconds;
      if (calls.yore_media_seek(media, to) < 0) throw new Error(String(calls.yore_media_error()));
    },
    read(count) {
      live();
      if (!Number.isInteger(count) || count < 1 || count > 8192)
        throw new RangeError("Invalid audio read size");
      const data = new Float32Array(count * channels);
      const frames = calls.yore_media_read(media, data, count);
      if (frames < 0) throw new Error(String(calls.yore_media_error()));
      return Array.from({ length: channels }, (_, channel) => {
        const pcm = new Float32Array(frames);
        for (let i = 0; i < frames; i++) pcm[i] = data[i * channels + channel] ?? 0;
        return pcm;
      });
    },
  };
}
