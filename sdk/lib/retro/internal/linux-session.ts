// A console session on Linux: the system's own libretro core, in a process of
// its own (sdk/platform/native/linux/engine/libretro.c). Battery saves are
// where RetroArch and the browser's cores have them, a folder for each core;
// saved states are files beside them.
import type { Canvas } from "../../../gui/toolkit.ts";
import type { StartEngine } from "../../../platform/native/linux/engine/contract.ts";
import type { OptionalPackageName } from "../../../platform/optional-packages.ts";
import * as vfs from "../../../system/files.ts";
import { bindEnginePads, showEngine } from "../../internal/engine-view.ts";
import { ensureVfsDir } from "../../wasm-fs.ts";
import type { RetroEngine, RetroLaunch, RetroSession } from "./engine.ts";
import { bindRetroKeys } from "./keys.ts";

interface Core {
  readonly package: OptionalPackageName;
  /** Its library's name, `<file>_libretro.so`. */
  readonly file: string;
  /** What it calls itself, and its folder of saves. */
  readonly name: string;
  /** Another's folder, whose battery saves it reads until it has its own. */
  readonly before?: string;
}

/** The system's core for each that a browser runs. */
const CORES: Readonly<Record<string, Core>> = {
  // Arch has no FCEUmm. Both keep a cartridge's battery as it is.
  fceumm: { package: "libretro-nestopia", file: "nestopia", name: "Nestopia", before: "FCEUmm" },
  snes9x: { package: "libretro-snes9x", file: "snes9x", name: "Snes9x" },
  gambatte: { package: "libretro-gambatte", file: "gambatte", name: "Gambatte" },
  mgba: { package: "libretro-mgba", file: "mgba", name: "mGBA" },
  genesis_plus_gx: {
    package: "libretro-genesis-plus-gx",
    file: "genesis_plus_gx",
    name: "Genesis Plus GX",
  },
};

/** The standard gamepad's button for each of the RetroPad's. */
const PAD_BUTTONS = [0, 2, 8, 9, 12, 13, 14, 15, 1, 3, 4, 5, 6, 7, 10, 11];

/** A battery save's file for each memory the console has. */
const MEMORY_FILES = ["srm", "rtc"];

const SAY = { memory: 0, game: 1, reset: 2, keepState: 3, state: 4 } as const;
const HEAR = { memory: 0, state: 1 } as const;
/** A console's picture is never larger. */
const PIXELS = 1024 * 1024;

const word = (value: number) => new Uint8Array(Uint32Array.of(value).buffer);

function coreOf(name: string): Core {
  const core = CORES[name];
  if (!core) throw new Error(`Unknown Retro core: ${name}`);
  return core;
}

async function read(path: string): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!(await vfs.stat(path))) return null;
  return new Uint8Array(await (await vfs.readBlob(path)).arrayBuffer());
}

/** Where things are on this computer. */
export interface RetroPlaces {
  readonly start: StartEngine;
  /** The engines' programs. */
  readonly engines: string;
  /** What some consoles need of their own (a disk drive's ROM), which the
   *  user puts there. */
  readonly system: string;
}

async function start(
  places: RetroPlaces,
  canvas: Canvas,
  launch: RetroLaunch,
): Promise<RetroSession> {
  const { signal } = launch;
  const core = coreOf(launch.core);
  const data = vfs.appDataFolder("retro");
  const game = launch.fileName.replace(/\.[^.]+$/, "");
  const saved = (folder: string, extension: string) =>
    `${data}/saves/${folder}/${game}.${extension}`;
  const stateFile = (slot: number) => `${data}/states/${core.name}/${game}.state${String(slot)}`;
  const memories = await Promise.all(
    MEMORY_FILES.map(
      async (extension) =>
        (await read(saved(core.name, extension))) ??
        (core.before ? read(saved(core.before, extension)) : null),
    ),
  );
  signal.throwIfAborted();

  let writes = Promise.resolve();
  const write = (path: string, bytes: Uint8Array<ArrayBuffer>) => {
    writes = writes
      .then(async () => {
        await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
        await vfs.writeBlob(path, bytes);
      })
      .catch((error: unknown) => {
        console.warn("[retro] could not save", path, error);
      });
  };

  const view = showEngine(
    canvas,
    places.start,
    {
      program: `${places.engines}/libretro`,
      words: [`/usr/lib/libretro/${core.file}_libretro.so`, launch.fileName, places.system],
      label: core.name,
      pixels: PIXELS,
      own(kind, bytes) {
        const which = new DataView(bytes.buffer).getUint32(0, true);
        const rest = bytes.slice(4);
        const extension = MEMORY_FILES[which];
        if (kind === HEAR.memory && extension) write(saved(core.name, extension), rest);
        else if (kind === HEAR.state) write(stateFile(which), rest);
      },
    },
    launch.onFailure,
  );
  const pads = bindEnginePads(view.engine);
  let disposal: Promise<void> | null = null;
  const dispose = () =>
    (disposal ??= (async () => {
      signal.removeEventListener("abort", abort);
      pads.close();
      await view.dispose();
      await writes;
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });

  let held = 0;
  bindRetroKeys(canvas, (index, value) => {
    const bit = 1 << (PAD_BUTTONS[index] ?? 31);
    held = value ? held | bit : held & ~bit;
    pads.hold(held);
  });
  const { engine } = view;
  memories.forEach((bytes, which) => {
    if (bytes) engine.say(SAY.memory, word(which), bytes);
  });
  engine.say(SAY.game, launch.rom);
  try {
    await view.ready;
    signal.throwIfAborted();
  } catch (error) {
    await dispose();
    throw error;
  }
  canvas.focus();
  return {
    core: core.name,
    pause() {
      engine.pause();
    },
    resume() {
      engine.resume();
    },
    reset() {
      engine.say(SAY.reset);
    },
    saveState(slot) {
      engine.say(SAY.keepState, word(slot));
    },
    loadState(slot) {
      // One that was just saved is written first.
      void writes
        .then(() => read(stateFile(slot)))
        .then((bytes) => {
          if (bytes) engine.say(SAY.state, bytes);
        })
        .catch((error: unknown) => {
          console.warn("[retro] could not read the saved state", error);
        });
    },
    setMuted(muted) {
      view.setMuted(muted);
    },
    dispose,
  };
}

export const linuxRetro = (places: RetroPlaces): RetroEngine => ({
  packages: (core) => [coreOf(core).package],
  start: (canvas, launch) => start(places, canvas, launch),
});
