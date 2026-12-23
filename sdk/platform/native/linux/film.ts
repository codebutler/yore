// The system's FFmpeg decodes a film's pictures (ffmpeg/film.c, in
// libyore-media.so), in a thread of the library's own.
import { dirname, join } from "node:path";
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import type { Film, FilmFormat, FilmSource } from "../film.ts";

const symbols = {
  yore_film_open: { args: ["buffer", "u64_fast", "i32"], returns: "ptr" },
  yore_film_open_file: { args: ["buffer", "i32"], returns: "ptr" },
  yore_film_close: { args: ["ptr"], returns: "void" },
  yore_film_state: { args: ["ptr", "buffer"], returns: "i32" },
  yore_film_error: { args: ["ptr"], returns: "cstring" },
  yore_film_take: { args: ["ptr", "f64", "buffer"], returns: "ptr" },
  yore_film_seek: { args: ["ptr", "f64"], returns: "void" },
  yore_film_fit: { args: ["ptr", "i32", "i32", "i32"], returns: "void" },
  yore_film_wait: { args: ["ptr", "i32"], returns: "i32" },
} as const;

type Pointer = number;
interface Calls {
  yore_film_open(data: Uint8Array, bytes: number, hardware: number): Pointer | null;
  yore_film_open_file(path: Uint8Array, hardware: number): Pointer | null;
  yore_film_close(film: Pointer): void;
  yore_film_state(film: Pointer, out: Float64Array): number;
  yore_film_error(film: Pointer): unknown;
  yore_film_take(film: Pointer, clock: number, out: Float64Array): Pointer | null;
  yore_film_seek(film: Pointer, seconds: number): void;
  yore_film_fit(film: Pointer, width: number, height: number, cover: number): void;
  yore_film_wait(film: Pointer, ms: number): number;
}

const ffi = runtimeFFI as {
  dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  toArrayBuffer(pointer: Pointer, offset: number, bytes: number): ArrayBuffer;
};

/** Beside the runtime, in the folder of the shared libraries. */
export function filmLibrary(): string {
  return process.env["YORE_MEDIA_LIBRARY"] ?? join(dirname(process.execPath), "libyore-media.so");
}

export interface LinuxFilm extends Film {
  /** Waits up to `ms` for the picture that was asked for last. False: there is
   *  none in it, or not in this time. Only for a thread that may wait. */
  wait(ms: number): boolean;
}

/** `hardware`: the graphics card may decode it, where there is one that can. A
 *  fault in its driver ends the process, so the desktop's own goes without. */
export function openLinuxFilm(
  source: FilmSource,
  { hardware = false, library = filmLibrary() }: { hardware?: boolean; library?: string } = {},
): LinuxFilm {
  const calls = ffi.dlopen(library, symbols).symbols;
  // An empty array has no address to give.
  if (!source.length) throw new Error("The film is empty");
  const allowed = hardware ? 1 : 0;
  const film =
    typeof source === "string"
      ? calls.yore_film_open_file(new TextEncoder().encode(`${source}\0`), allowed)
      : calls.yore_film_open(source, source.length, allowed);
  if (!film) throw new Error("The film cannot be opened: out of memory");
  const about = new Float64Array(5);
  const taken = new Float64Array(5);
  let closed = false;
  let known: FilmFormat | null = null;
  const live = (): Pointer => {
    if (closed) throw new Error("The film is closed");
    return film;
  };
  const state = (): number => {
    const now = calls.yore_film_state(live(), about);
    if (now < 0) throw new Error(String(calls.yore_film_error(film)));
    return now;
  };
  return {
    format() {
      if (!state()) return null;
      const [width = 0, height = 0, duration = 0, sound = 0] = about;
      return (known ??= { width, height, duration, sound: sound !== 0 });
    },
    take(clock) {
      const pixels = calls.yore_film_take(live(), clock, taken);
      if (!pixels) return null;
      const [width = 0, height = 0, stride = 0, at = 0] = taken;
      const bytes = ffi.toArrayBuffer(pixels, 0, stride * height);
      return { width, height, stride, at, pixels: new Uint8Array(bytes) };
    },
    next: () => ((taken[4] ?? -1) < 0 ? null : (taken[4] ?? null)),
    over() {
      state();
      return about[4] !== 0;
    },
    seek(seconds) {
      calls.yore_film_seek(live(), seconds);
      taken[4] = -1;
    },
    fit(width, height, cover) {
      calls.yore_film_fit(live(), Math.round(width), Math.round(height), cover ? 1 : 0);
    },
    wait: (ms) => calls.yore_film_wait(live(), ms) === 1,
    close() {
      if (closed) return;
      closed = true;
      calls.yore_film_close(film);
    },
  };
}
