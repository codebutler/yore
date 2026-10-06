// Same MIDI backends as the browser, executing inside an owned audio graph worker.
import { createLocalBackend, type AmpBackend, type AmpMidi } from "./backend.ts";
import type { AudioTaskDefinition } from "../../sdk/system/audio/backends.ts";
export async function create(options: {
  name: string;
  soundfont: string;
}): Promise<AudioTaskDefinition> {
  let override: Set<number> | null = null;
  const backend: AmpBackend = await createLocalBackend(
    options.name,
    options.soundfont,
    () => override,
  );
  try {
    await backend.init();
  } catch (error) {
    try {
      await backend.dispose?.();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "MIDI initialization rollback failed");
    }
    throw error;
  }
  return {
    async call(method, args) {
      switch (method) {
        case "load":
          override =
            Array.isArray(args[3]) &&
            args[3].every((value) => Number.isInteger(value) && value >= 0 && value < 16)
              ? new Set(args[3] as number[])
              : null;
          await backend.loadMidi(args[0] as AmpMidi, args[1] as ArrayBuffer, args[2] as string);
          break;
        case "play":
          await backend.play(args[0] as number);
          break;
        case "pause":
          backend.pause();
          break;
        case "stop":
          backend.stop();
          break;
        case "seek":
          backend.seek(args[0] as number);
          break;
        case "mute":
          backend.setChannelMuted?.(args[0] as number, args[1] as boolean);
          break;
        default:
          throw new Error("Unknown MIDI backend operation");
      }
      return { position: backend.getPositionSec(), cat: backend.getCatChannels?.() ?? [] };
    },
    snapshot: () => ({ position: backend.getPositionSec(), cat: backend.getCatChannels?.() ?? [] }),
    async dispose() {
      backend.stop();
      await backend.dispose?.();
    },
  };
}
