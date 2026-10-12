// App-owned first-boot content. The desktop calls this during default seeding
// so its Wrench Examples folder shortcut works before Wrench itself is opened.
import { appFolderIcon, list, mkdir, move, remove, stat, write } from "../../sdk/system/files.ts";
import { SAMPLE_CATEGORIES, SAMPLES } from "./sample-catalog.ts";

export const EXAMPLES_FOLDER = "/Home/Documents/Wrench/Examples";
export const EXAMPLES_SEED_KEY = "yore.wrench.examples-seed-version";
const SEED_VERSION = "4";
const OLD_CODE_FILES = new Set(["hello-terminal.wrench", "tasks-code.wrench"]);
const NEW_GAME_FILES = new Set([
  "arkanoid.wrench",
  "asteroids.wrench",
  "chomp.wrench",
  "invaders.wrench",
  "mines.wrench",
  "pinball.wrench",
  "reversi.wrench",
  "walls.wrench",
]);

function version2Path(sample: (typeof SAMPLES)[number]): string {
  const folder = OLD_CODE_FILES.has(sample.file)
    ? "Code-Only Apps"
    : sample.category === "apps"
      ? "Example Apps"
      : sample.category === "libraries"
        ? "Shared Libraries"
        : "Games";
  return `${EXAMPLES_FOLDER}/${folder}/${sample.title}.wrench`;
}

export function examplePath(sample: (typeof SAMPLES)[number]): string {
  const category = SAMPLE_CATEGORIES.find((entry) => entry.id === sample.category)!;
  return `${EXAMPLES_FOLDER}/${category.label}/${sample.title}.wrench`;
}

async function ensureFolder(path: string): Promise<void> {
  let current = "";
  for (const part of path.split("/").slice(1)) {
    current += `/${part}`;
    if (current === "/Home") continue;
    await mkdir(
      current,
      current === EXAMPLES_FOLDER ? { icon: appFolderIcon("px-wrench") } : undefined,
    );
  }
}

/** Copy every shipped project into the VFS once. Older versions used flat
 * filenames or four category folders; move their files to preserve edits.
 * Existing paths always win, and a failed read leaves the seed retryable. */
export async function seedWrenchExamples(
  assets: { read(path: string): Promise<Uint8Array> },
  storage: { read(key: string): string | null; write(key: string, value: string): void },
): Promise<void> {
  const stored = storage.read(EXAMPLES_SEED_KEY);
  if (stored === SEED_VERSION) return;
  await ensureFolder(EXAMPLES_FOLDER);
  for (const category of SAMPLE_CATEGORIES)
    await ensureFolder(`${EXAMPLES_FOLDER}/${category.label}`);
  const files = new Map<string, { source: string; previousPaths?: string[] }>();
  for (const sample of SAMPLES) {
    files.set(examplePath(sample), {
      source: sample.file,
      previousPaths: [version2Path(sample), `${EXAMPLES_FOLDER}/${sample.file}`],
    });
    for (const [path, source] of Object.entries(sample.libraries ?? {}))
      files.set(path, { source });
  }
  for (const [path, { source, previousPaths }] of files) {
    if (await stat(path)) continue;
    await ensureFolder(path.slice(0, path.lastIndexOf("/")));
    let moved = false;
    for (const oldPath of previousPaths ?? []) {
      if (oldPath === path || !(await stat(oldPath))) continue;
      await move(oldPath, path);
      moved = true;
      break;
    }
    if (moved) continue;
    // Existing profiles gain the new games without restoring samples they removed.
    if (stored !== null && !NEW_GAME_FILES.has(source)) continue;
    const body = new TextDecoder().decode(await assets.read(`apps/wrench/samples/${source}`));
    await write(path, { type: "wrench", creator: "wrench", body });
  }
  for (const name of ["Example Apps", "Code-Only Apps", "Shared Libraries"]) {
    const oldFolder = `${EXAMPLES_FOLDER}/${name}`;
    if ((await stat(oldFolder)) && (await list(oldFolder)).length === 0) await remove(oldFolder);
  }
  storage.write(EXAMPLES_SEED_KEY, SEED_VERSION);
}
