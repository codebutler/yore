// The Palm as a program of the computer's: PumpkinOS in a sandbox, with one
// folder of its own for all its programs and their data. A Palm program may
// hold code for this computer's processor (its `dlib` resource), which
// PumpkinOS runs as it is, so the sandbox is what keeps it from the user's
// files, the network and other programs.
import { mkdirSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import type { ShelfItem } from "../shelf/items.ts";
import type { ShelfStart } from "../shelf/shelf.ts";
import { openSandbox } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { heard, soundIntoPipe } from "../../../../sdk/platform/native/linux/programs/heard.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import type { PropertySection } from "../../../../sdk/gui/toolkit.ts";

/** Where the package puts PumpkinOS. */
const ENGINE = "/usr/lib/yore/pumpkin";
/** Its own programs: made for this processor, and new with each release. */
const SYSTEM = ["BOOT.prc", "Launcher.prc", "Preferences.prc", "Command.prc", "CompatDB.prc"];
const STARTERS = ["vexed-hires.prc", "Classic Levels.pdb", "calc_en.prc", "MathLib.prc"];
/** What the sandbox calls things. */
const ROOM = "/palm";
const SOUND = "/run/user/yore/sound";

export const DESKTOP = "desktop";
export const HANDHELD = "handheld";

const SCREENS: Readonly<Record<string, { width: number; height: number }>> = {
  small: { width: 800, height: 600 },
  medium: { width: 1024, height: 768 },
  large: { width: 1280, height: 960 },
};

export const DEFAULTS = { screen: "small", scale: "1" };

const SCALE = {
  key: "scale",
  label: "Pixels",
  kind: "enum" as const,
  options: ["1", "2", "3"].map((value) => ({ value, label: `${value} × ${value}` })),
  description: "How many of the screen’s pixels one of the Palm’s takes, each way.",
};

export const settingsOf = (id: string): readonly PropertySection[] => [
  {
    id: "screen",
    label: "Screen",
    specs: [
      ...(id === DESKTOP
        ? [
            {
              key: "screen",
              label: "Size",
              kind: "enum" as const,
              options: Object.entries(SCREENS).map(([value, { width, height }]) => ({
                value,
                label: `${String(width)} × ${String(height)}`,
              })),
            },
          ]
        : []),
      SCALE,
    ],
  },
];

/** The script PumpkinOS starts with. */
export function startScript(id: string, values: ShelfItem["values"]): string {
  const screen = SCREENS[String(values["screen"] ?? DEFAULTS.screen)] ?? SCREENS["small"];
  const scale = Math.min(
    3,
    Math.max(1, Math.trunc(Number(values["scale"] ?? DEFAULTS.scale)) || 1),
  );
  const start =
    id === HANDHELD
      ? { mode: 2, dia: true, width: 320, height: 544 }
      : { mode: 0, width: screen?.width, height: screen?.height };
  const all = {
    ...start,
    ...{ xfactor: scale, yfactor: scale, software: true, fullrefresh: true },
    ...{ density: 144, hdepth: 16, depth: 16 },
  };
  return `function cleanup_callback()
  if pumpkin then
    pumpkin.finish()
  end
end

pit.cleanup(cleanup_callback)
pit.loadlib("liblsdl2")
pit.mount("${ROOM}/vfs/", "/")

pumpkin = pit.loadlib("libos")
pumpkin.init()
pumpkin.start {
${Object.entries(all)
  .map(([name, value]) => `  ${name} = ${String(value)}`)
  .join(",\n")}
}
`;
}

/** What a file is called where PumpkinOS looks for programs to install. */
export function installName(path: string): string {
  const name = basename(path).replaceAll("%", "_").replaceAll("..", "_");
  return name.startsWith(".") ? `_${name}` : name;
}

/** Whether `bytes` begin a Palm database: a program is one too. */
export function isPalmFile(bytes: Uint8Array): boolean {
  const HEADER = 78;
  // A name that ends, and further on what it is and whose, four letters each.
  return (
    bytes.length >= HEADER &&
    bytes.subarray(0, 32).indexOf(0) > 0 &&
    bytes.subarray(60, 68).every((byte) => byte >= 32 && byte < 127)
  );
}

/** Puts a program or its data where PumpkinOS installs it when it starts. */
export async function install(data: string, path: string): Promise<void> {
  if (!isPalmFile(await readFile(path)))
    throw new Error(`${basename(path)} is no Palm program, and no data of one.`);
  const folder = join(data, "app_install");
  await mkdir(folder, { recursive: true });
  const to = join(folder, installName(path));
  // Never half a file.
  await copyFile(path, `${to}.new`);
  await rename(`${to}.new`, to);
}

/** Puts there what comes with PumpkinOS and with Yore, where that is new. */
async function seed(data: string, starters: string): Promise<void> {
  const read = (path: string) => readFile(path, "utf8").catch(() => null);
  const release = (await readFile(join(ENGINE, "release"), "utf8")).trim();
  const kept = join(data, ".system-version");
  // The browser's Palm has programs for WebAssembly under the same names.
  if ((await read(kept))?.trim() !== release) {
    for (const name of SYSTEM) await install(data, join(ENGINE, "vfs/app_install", name));
    await writeFile(kept, release);
  }
  const seeded = join(data, ".starter-apps-seeded");
  if ((await read(seeded)) === null) {
    for (const name of STARTERS) await install(data, join(starters, name));
    await writeFile(seeded, "1");
  }
}

export interface PalmOptions {
  readonly item: ShelfItem;
  /** What its window is known by (`ShelfOptions.start`). */
  readonly names: Readonly<Record<string, string>>;
  /** The app id of its window. */
  readonly window: string;
  readonly data: string;
  /** Where the programs that came with Yore are. */
  readonly starters: string;
  readonly runtime: string;
  /** Another word for each start. */
  readonly mark: string;
}

export async function palmStart(options: PalmOptions): Promise<ShelfStart> {
  const { item, names, window, data, starters, runtime, mark } = options;
  for (const name of ["app_storage", "app_card", "app_install"])
    await mkdir(join(data, name), { recursive: true });
  await seed(data, starters);

  const display = process.env["WAYLAND_DISPLAY"];
  if (!display) throw new Error("There is no session to show its window in.");
  const folder = join(runtime, "yore", "pumpkin");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const socket = join(folder, mark);
  const sound = join(folder, `${mark}.sound`);
  makeNamedPipe(sound);
  const over = async () => {
    await rm(socket, { force: true });
    await rm(sound, { force: true });
  };
  try {
    const sandbox = openSandbox(
      {
        folder: ROOM,
        folders: [
          { from: data, to: `${ROOM}/vfs`, writable: true },
          { from: sound, to: SOUND, writable: true },
        ],
        texts: {
          [`${ROOM}/pumpkin.lua`]: startScript(item.id, item.values),
          [`${ROOM}/alsa.conf`]: soundIntoPipe(SOUND),
        },
        environment: {
          ...names,
          LD_LIBRARY_PATH: `${ENGINE}/bin`,
          SDL_VIDEODRIVER: "wayland",
          SDL_AUDIODRIVER: "alsa",
          ALSA_CONFIG_PATH: `${ROOM}/alsa.conf`,
        },
        wayland: openApartSocket(isAbsolute(display) ? display : join(runtime, display), socket, {
          app: window,
          instance: mark,
        }),
      },
      [`${ENGINE}/pumpkin`, "-d", "1", "-s", "libscriptlua", `${ROOM}/pumpkin.lua`],
    );
    return {
      command: heard(sound, item.name, sandbox.command),
      folder: "/",
      files: sandbox.files,
      close: () => {
        sandbox.close();
      },
      over,
    };
  } catch (error) {
    await over();
    throw error;
  }
}
