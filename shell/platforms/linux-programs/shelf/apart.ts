// A game or a program of the shelf that runs apart: in a sandbox with a window,
// sound and the folders it is given, and nothing else (bubblewrap.ts).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  openSandbox,
  type Sandbox,
  type SandboxFolder,
  type SandboxOptions,
} from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { heard, soundIntoPipe } from "../../../../sdk/platform/native/linux/programs/heard.ts";
import { makeNamedPipe } from "../../../../sdk/platform/native/linux/programs/libc.ts";
import { entryId } from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { openApartSocket } from "../../../../sdk/platform/native/linux/wayland/apart-socket.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import type { ShelfItem } from "./items.ts";
import type { ShelfStart } from "./shelf.ts";

/** What the sandbox calls them. */
const SOUND = "/run/user/yore/sound";
const SOUND_SETTINGS = "/run/user/yore/alsa.conf";

export interface ApartOptions {
  readonly app: string;
  readonly item: ShelfItem;
  /** What `ShelfOptions.start` was given. */
  readonly names: Readonly<Record<string, string>>;
  readonly sandbox: Omit<SandboxOptions, "wayland">;
  /** One that uses SDL is told what to draw and to play with. */
  readonly command: readonly string[];
  /** It plays nothing. */
  readonly silent?: boolean;
  over?(started: boolean): Promise<void>;
}

export function startApart(options: ApartOptions): ShelfStart {
  const { app, item, names, sandbox: wanted, command, silent = false } = options;
  const { runtime } = xdgFolders(process.env, homedir());
  const display = process.env["WAYLAND_DISPLAY"];
  if (!runtime || !display) throw new Error("There is no session to show its window in.");
  const folder = join(runtime, "yore", app);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const mark = randomBytes(4).toString("hex");
  const socket = join(folder, mark);
  const sound = join(folder, `${mark}.sound`);
  let sandbox: Sandbox;
  try {
    if (!silent) makeNamedPipe(sound);
    sandbox = openSandbox(
      {
        ...wanted,
        ...(silent
          ? {}
          : {
              folders: [...wanted.folders, { from: sound, to: SOUND, writable: true }],
              texts: { ...wanted.texts, [SOUND_SETTINGS]: soundIntoPipe(SOUND) },
            }),
        environment: {
          SDL_VIDEODRIVER: "wayland",
          ...(silent ? {} : { SDL_AUDIODRIVER: "alsa", ALSA_CONFIG_PATH: SOUND_SETTINGS }),
          ...names,
          ...wanted.environment,
        },
        wayland: openApartSocket(isAbsolute(display) ? display : join(runtime, display), socket, {
          app: entryId(app, item.id),
          instance: mark,
        }),
      },
      command,
    );
  } catch (error) {
    rmSync(sound, { force: true });
    throw error;
  }
  return {
    apart: true,
    command: silent ? sandbox.command : heard(sound, item.name, sandbox.command),
    folder: "/",
    files: sandbox.files,
    close: () => {
      sandbox.close();
    },
    async over(started) {
      await rm(socket, { force: true });
      await rm(sound, { force: true });
      await options.over?.(started);
    },
  };
}

/** Runs a tool that sees nothing but `folders`. One made with SDL starts with
 *  neither a screen nor sound, and it has none here. */
export async function runApart(
  folders: readonly SandboxFolder[],
  command: readonly string[],
): Promise<void> {
  const environment = { SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" };
  const sandbox = openSandbox({ folder: "/", folders, environment }, command);
  let said = "";
  try {
    const [program = "", ...args] = sandbox.command;
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe", ...sandbox.files] });
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (bytes: Uint8Array) => {
        said = (said + new TextDecoder().decode(bytes)).slice(-4096);
      });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0) throw new Error(said.trim().split("\n").at(-1) || "It did not work.");
  } finally {
    sandbox.close();
  }
}
