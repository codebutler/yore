// The Palm as a program of the computer's: PumpkinOS in a sandbox, with one
// folder of its own for all its programs and their data. A Palm program may
// hold code for this computer's processor (its `dlib` resource), which
// PumpkinOS runs as it is, so the sandbox is what keeps it from the user's
// files, the network and other programs.
//
// The Palm's folder, `vfs`, is the Palm's: it may put a link in there at any
// time, so nothing is written to it from here. What is to be installed waits in
// `coming`, which the Palm may read, and is copied in from inside the sandbox.
// What this side remembers is beside the two, where the Palm sees nothing.
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PropertySection } from "../../../../sdk/gui/toolkit.ts";
import { startApart } from "../shelf/apart.ts";
import type { ShelfItem } from "../shelf/items.ts";
import type { ShelfStart } from "../shelf/shelf.ts";

/** Where the package puts PumpkinOS. */
const ENGINE = "/usr/lib/yore/pumpkin";
/** Its own programs: made for this processor, and new with each release. */
const SYSTEM = ["BOOT.prc", "Launcher.prc", "Preferences.prc", "Command.prc", "CompatDB.prc"];
const STARTERS = ["vexed-hires.prc", "Classic Levels.pdb", "calc_en.prc", "MathLib.prc"];
/** What the sandbox calls things. */
const ROOM = "/palm";
/** Copies in what comes, each once, whatever happens to this side meanwhile;
 *  then PumpkinOS starts. */
const INSTALL = `
mkdir -p vfs/app_storage vfs/app_card vfs/app_install || exit
for each in coming/*/; do
  name=$(basename "$each")
  [ -d "$each" ] && ! grep -qsxF "$name" vfs/.installed || continue
  cp --remove-destination "$each"* vfs/app_install/ && echo "$name" >>vfs/.installed || exit
done
exec "$@"
`;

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
  // As a handheld it runs one program at a time (1). With several (2) it draws
  // before there is a program to draw for, and ends at once.
  const start =
    id === HANDHELD
      ? { mode: 1, dia: true, width: 320, height: 544 }
      : { mode: 0, width: screen?.width, height: screen?.height };
  const all = {
    ...start,
    xfactor: scale,
    yfactor: scale,
    software: true,
    fullrefresh: true,
    density: 144,
    hdepth: 16,
    depth: 16,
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

/** Where the Palm has its files. */
export const palmFolder = (data: string) => join(data, "vfs");
const comingFolder = (data: string) => join(data, "coming");

/** Has the Palm install the files, which are programs or their data, when it
 *  starts. They come together or not at all. */
export async function install(
  data: string,
  paths: readonly string[],
  read: (path: string) => Promise<Uint8Array> = readFile,
): Promise<void> {
  const all = await Promise.all(
    paths.map(async (path) => ({ name: installName(path), bytes: await read(path) })),
  );
  const wrong = all.findIndex(({ bytes }) => !isPalmFile(bytes));
  if (wrong >= 0)
    throw new Error(`${basename(paths[wrong] ?? "")} is no Palm program, and no data of one.`);
  await mkdir(comingFolder(data), { recursive: true });
  // One that begins with a dot is not whole yet.
  const made = await mkdtemp(join(comingFolder(data), ".new-"));
  for (const { name, bytes } of all) await writeFile(join(made, name), bytes);
  await rename(made, join(comingFolder(data), basename(made).slice(1)));
}

/** Has it install what comes with PumpkinOS and with Yore, where that is new. */
async function seed(data: string, starters: string): Promise<void> {
  const read = (path: string) => readFile(path, "utf8").catch(() => null);
  const release = (await readFile(join(ENGINE, "release"), "utf8")).trim();
  const kept = join(data, ".system-version");
  // The browser's Palm has programs for WebAssembly under the same names.
  if ((await read(kept))?.trim() !== release) {
    await install(
      data,
      SYSTEM.map((name) => join(ENGINE, "vfs/app_install", name)),
    );
    await writeFile(kept, release);
  }
  const seeded = join(data, ".starter-apps-seeded");
  if ((await read(seeded)) === null) {
    await install(
      data,
      STARTERS.map((name) => join(starters, name)),
    );
    await writeFile(seeded, "1");
  }
}

/** The Palm's folder, made if there is none: the files of the browser's Palm,
 *  which had them beside what it remembered, are moved into it. */
export async function openPalmFolder(data: string): Promise<void> {
  const folder = palmFolder(data);
  await mkdir(data, { recursive: true });
  // Made whole, and only then where a Palm may have it.
  const made = `${folder}.new`;
  if (await isThere(folder)) return;
  await mkdir(made, { recursive: true });
  for (const name of ["app_storage", "app_card"])
    if (await isThere(join(data, name))) await rename(join(data, name), join(made, name));
  await rename(made, folder);
}
const isThere = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

export interface PalmOptions {
  readonly item: ShelfItem;
  /** What its window is known by (`ShelfOptions.start`). */
  readonly names: Readonly<Record<string, string>>;
  /** The app's own folder: no link leads to it. */
  readonly data: string;
  /** Where the programs that came with Yore are. */
  readonly starters: string;
}

export async function palmStart({ item, names, data, starters }: PalmOptions): Promise<ShelfStart> {
  await openPalmFolder(data);
  await seed(data, starters);
  const coming = comingFolder(data);
  await mkdir(coming, { recursive: true });
  const installed = (await readdir(coming)).filter((name) => !name.startsWith("."));
  return startApart({
    app: "pumpkin",
    item,
    names,
    sandbox: {
      folder: ROOM,
      folders: [
        { from: palmFolder(data), to: `${ROOM}/vfs`, writable: true },
        { from: coming, to: `${ROOM}/coming` },
      ],
      texts: { [`${ROOM}/pumpkin.lua`]: startScript(item.id, item.values) },
      environment: { LD_LIBRARY_PATH: `${ENGINE}/bin` },
    },
    command: [
      "bash",
      "-c",
      INSTALL,
      "install",
      `${ENGINE}/pumpkin`,
      "-d",
      "1",
      "-s",
      "libscriptlua",
      `${ROOM}/pumpkin.lua`,
    ],
    async over(started) {
      if (!started) return;
      for (const name of installed) await rm(join(coming, name), { recursive: true, force: true });
    },
  });
}
