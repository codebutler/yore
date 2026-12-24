// The Bun FFI boundary is private to the native host; no JS callback runs on SDL's audio thread.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import { dlopen as runtimeDlopen } from "bun:ffi";
import type { AudioDriver } from "./output.ts";
import { createAudioOutput } from "./output.ts";
import { NoSoundOutputError } from "../../audio-host.ts";

const definitions = {
  SDL_SetAppMetadataProperty: { args: ["buffer", "buffer"], returns: "bool" },
  SDL_SetHint: { args: ["buffer", "buffer"], returns: "bool" },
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
} as const;
/** A native pointer as Bun's FFI hands one out: a number it brands. The
 *  desktop typechecks without Bun's declarations, so the brand is spelled
 *  here, the shape Bun's own `Pointer` has. */
type Pointer = number & { readonly __pointer__: null };
/** What Bun binds `definitions` to. A "ptr" result is null for NULL and a
 *  bigint past 2^53; a "cstring" result is null for NULL. */
type Sdl = {
  SDL_SetAppMetadataProperty(name: Uint8Array, value: Uint8Array): boolean;
  SDL_SetHint(name: Uint8Array, value: Uint8Array): boolean;
  SDL_InitSubSystem(flags: number): boolean;
  SDL_QuitSubSystem(flags: number): void;
  SDL_GetError(): string | null;
  SDL_OpenAudioDeviceStream(
    device: number,
    spec: Int32Array,
    callback: null,
    userdata: null,
  ): Pointer | bigint | null;
  SDL_ResumeAudioStreamDevice(stream: Pointer): boolean;
  SDL_SetAudioStreamFormat(stream: Pointer, spec: Int32Array, output: null): boolean;
  SDL_PutAudioStreamData(stream: Pointer, data: Float32Array, length: number): boolean;
  SDL_GetAudioStreamQueued(stream: Pointer): number;
  SDL_SetAudioStreamGain(stream: Pointer, gain: number): boolean;
  SDL_GetAudioStreamGain(stream: Pointer): number;
  SDL_FlushAudioStream(stream: Pointer): boolean;
  SDL_DestroyAudioStream(stream: Pointer): void;
};
const open: (path: string, descriptors: typeof definitions) => { symbols: Sdl; close(): void } =
  runtimeDlopen;

/** Who the system's mixer says is playing: a name for people and an icon's
 *  name in the system's theme. */
export interface SoundIdentity {
  readonly name: string;
  readonly icon: string;
}

/** SDL 3.4.16, little-endian float PCM. Sources/libraries remain in the verified external cache.
 *  Without `as`, the mixer shows the executable's name. */
export function createSdlAudio(path: string, as?: SoundIdentity) {
  const library = open(path, definitions);
  const s = library.symbols;
  let initialized = false;
  let disposed = false;
  /** The open streams, by the handle the output knows each by. */
  const streams = new Map<number, Pointer>();
  const spec = (rate: number, channels: number) => new Int32Array([0x8120, channels, rate]);
  /** SDL's last error; it answers null when it has none to give. */
  const lastError = (): string => s.SDL_GetError() ?? "no SDL error";
  const text = (value: string) => new TextEncoder().encode(`${value}\0`);
  function check(ok: boolean, operation: string) {
    if (!ok) throw new Error(`${operation}: ${lastError()}`);
  }
  function stream(handle: number) {
    const pointer = streams.get(handle);
    if (pointer === undefined) throw new Error(`SDL audio stream ${String(handle)} is not open`);
    return pointer;
  }
  const driver: AudioDriver = {
    ensure() {
      if (disposed) throw new Error("SDL audio disposed");
      if (initialized) return;
      if (as) {
        // Its id, `SDL_APP_ID`, is the windows' too and is left as it is.
        check(
          s.SDL_SetAppMetadataProperty(text("SDL.app.metadata.name"), text(as.name)),
          "Name the app",
        );
        s.SDL_SetHint(text("SDL_AUDIO_DEVICE_APP_ICON_NAME"), text(as.icon));
      }
      if (!s.SDL_InitSubSystem(0x10)) throw new NoSoundOutputError(lastError());
      initialized = true;
    },
    renew() {
      // SDL picks the computer's sound system once, as it starts: a sound
      // server that came after that is found only by starting again.
      if (!initialized || disposed || streams.size) return;
      s.SDL_QuitSubSystem(0x10);
      initialized = false;
    },
    open(rate, channels) {
      driver.ensure();
      const opened = s.SDL_OpenAudioDeviceStream(0xffffffff, spec(rate, channels), null, null);
      if (!opened) throw new NoSoundOutputError(lastError());
      if (typeof opened === "bigint") throw new Error("Open SDL audio output: pointer past 2^53");
      // Set initial silence before resuming; the owner installs its effective gain before queueing.
      try {
        check(s.SDL_SetAudioStreamGain(opened, 0), "Initialize audio gain");
        check(s.SDL_ResumeAudioStreamDevice(opened), "Resume audio output");
      } catch (error) {
        s.SDL_DestroyAudioStream(opened);
        throw error;
      }
      streams.set(opened, opened);
      return opened;
    },
    format(handle, rate, channels) {
      check(
        s.SDL_SetAudioStreamFormat(stream(handle), spec(rate, channels), null),
        "Set PCM format",
      );
    },
    put(handle, data) {
      check(s.SDL_PutAudioStreamData(stream(handle), data, data.byteLength), "Queue PCM");
    },
    queued(handle) {
      const bytes = s.SDL_GetAudioStreamQueued(stream(handle));
      if (bytes < 0) throw new Error(`Read audio queue: ${lastError()}`);
      return bytes;
    },
    gain(handle, value) {
      check(s.SDL_SetAudioStreamGain(stream(handle), value), "Set audio gain");
    },
    readGain(handle) {
      const value = s.SDL_GetAudioStreamGain(stream(handle));
      if (value < 0) throw new Error(`Read audio gain: ${lastError()}`);
      return value;
    },
    flush(handle) {
      check(s.SDL_FlushAudioStream(stream(handle)), "Flush audio tail");
    },
    close(handle) {
      const pointer = streams.get(handle);
      if (pointer === undefined) return;
      streams.delete(handle);
      s.SDL_DestroyAudioStream(pointer);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const handle of streams.keys()) driver.close(handle);
      if (initialized) s.SDL_QuitSubSystem(0x10);
      library.close();
    },
  };
  return createAudioOutput(driver);
}
