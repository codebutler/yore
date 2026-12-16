// The Bun FFI boundary is private to the native host; no JS callback runs on SDL's audio thread.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen as runtimeDlopen } from "bun:ffi";
import type { AudioDriver } from "./output.ts";
import { createAudioOutput } from "./output.ts";

const definitions = {
  SDL_InitSubSystem: { args: ["u32"], returns: "bool" },
  SDL_QuitSubSystem: { args: ["u32"], returns: "void" },
  SDL_GetError: { args: [], returns: "cstring" },
  SDL_OpenAudioDeviceStream: { args: ["u32", "buffer", "ptr", "ptr"], returns: "ptr" },
  SDL_ResumeAudioStreamDevice: { args: ["ptr"], returns: "bool" },
  SDL_SetAudioStreamFormat: { args: ["ptr", "buffer", "ptr"], returns: "bool" },
  SDL_PutAudioStreamData: { args: ["ptr", "buffer", "i32"], returns: "bool" },
  SDL_GetAudioStreamQueued: { args: ["ptr"], returns: "i32" },
  SDL_SetAudioStreamGain: { args: ["ptr", "f32"], returns: "bool" },
  SDL_GetAudioStreamGain: { args: ["ptr"], returns: "f32" },
  SDL_FlushAudioStream: { args: ["ptr"], returns: "bool" },
  SDL_DestroyAudioStream: { args: ["ptr"], returns: "void" },
};
type Sdl = {
  SDL_InitSubSystem(flags: number): boolean;
  SDL_QuitSubSystem(flags: number): void;
  SDL_GetError(): string;
  SDL_OpenAudioDeviceStream(
    device: number,
    spec: Int32Array,
    callback: null,
    userdata: null,
  ): number;
  SDL_ResumeAudioStreamDevice(stream: number): boolean;
  SDL_SetAudioStreamFormat(stream: number, spec: Int32Array, output: null): boolean;
  SDL_PutAudioStreamData(stream: number, data: Float32Array, length: number): boolean;
  SDL_GetAudioStreamQueued(stream: number): number;
  SDL_SetAudioStreamGain(stream: number, gain: number): boolean;
  SDL_GetAudioStreamGain(stream: number): number;
  SDL_FlushAudioStream(stream: number): boolean;
  SDL_DestroyAudioStream(stream: number): void;
};
// Cast like the other bun:ffi modules: `bun compile --aot` checks this file
// with Bun's declarations, where `dlopen` is generic over its definitions.
const open = runtimeDlopen as unknown as (
  path: string,
  definitions: object,
) => { symbols: Sdl; close(): void };

/** SDL 3.4.16, little-endian float PCM. Sources/libraries remain in the verified external cache. */
export function createSdlAudio(path: string) {
  const library = open(path, definitions);
  const s = library.symbols;
  let initialized = false;
  let disposed = false;
  const streams = new Set<number>();
  const spec = (rate: number, channels: number) => new Int32Array([0x8120, channels, rate]);
  function check(ok: boolean, operation: string) {
    if (!ok) throw new Error(`${operation}: ${s.SDL_GetError()}`);
  }
  const driver: AudioDriver = {
    ensure() {
      if (disposed) throw new Error("SDL audio disposed");
      if (initialized) return;
      check(s.SDL_InitSubSystem(0x10), "Initialize SDL audio");
      initialized = true;
    },
    open(rate, channels) {
      driver.ensure();
      const stream = s.SDL_OpenAudioDeviceStream(0xffffffff, spec(rate, channels), null, null);
      if (!stream) throw new Error(`Open SDL audio output: ${s.SDL_GetError()}`);
      // Set initial silence before resuming; the owner installs its effective gain before queueing.
      try {
        check(s.SDL_SetAudioStreamGain(stream, 0), "Initialize audio gain");
        check(s.SDL_ResumeAudioStreamDevice(stream), "Resume audio output");
      } catch (error) {
        s.SDL_DestroyAudioStream(stream);
        throw error;
      }
      streams.add(stream);
      return stream;
    },
    format(stream, rate, channels) {
      check(s.SDL_SetAudioStreamFormat(stream, spec(rate, channels), null), "Set PCM format");
    },
    put(stream, data) {
      check(s.SDL_PutAudioStreamData(stream, data, data.byteLength), "Queue PCM");
    },
    queued(stream) {
      const bytes = s.SDL_GetAudioStreamQueued(stream);
      if (bytes < 0) throw new Error(`Read audio queue: ${s.SDL_GetError()}`);
      return bytes;
    },
    gain(stream, value) {
      check(s.SDL_SetAudioStreamGain(stream, value), "Set audio gain");
    },
    readGain(stream) {
      const value = s.SDL_GetAudioStreamGain(stream);
      if (value < 0) throw new Error(`Read audio gain: ${s.SDL_GetError()}`);
      return value;
    },
    flush(stream) {
      check(s.SDL_FlushAudioStream(stream), "Flush audio tail");
    },
    close(stream) {
      if (streams.delete(stream)) s.SDL_DestroyAudioStream(stream);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const stream of streams) driver.close(stream);
      if (initialized) s.SDL_QuitSubSystem(0x10);
      library.close();
    },
  };
  return createAudioOutput(driver);
}
