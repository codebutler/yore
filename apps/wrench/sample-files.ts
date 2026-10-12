// App-owned first-boot content. The desktop calls this during default seeding
// so its Wrench Examples folder shortcut works before Wrench itself is opened.
import type { UiEnvironment } from "../../sdk/gui/environment.ts";
import {
  appFolderIcon,
  list,
  mkdir,
  move,
  patch,
  readText,
  remove,
  stat,
  write,
} from "../../sdk/system/files.ts";
import { SAMPLE_CATEGORIES, SAMPLES } from "./sample-catalog.ts";

export const EXAMPLES_FOLDER = "/Home/Documents/Wrench/Examples";
export const EXAMPLES_SEED_KEY = "yore.wrench.examples-seed-version";
const SEED_VERSION = "8";
const RETIRED_REACTION_TEST_HASH =
  "3b8fd0e42cf32437e01483e4abbbbf788c963494b1d14ccdbce4f6e3c6e89be4";
const OLD_CODE_FILES = new Set(["hello-terminal.wrench", "tasks-code.wrench"]);
const WINDOW_TARGETS: Record<string, string> = {
  "arkanoid.wrench": "arkanoid-app",
  "asteroids.wrench": "asteroids-app",
  "chomp.wrench": "chomp-app",
  "invaders.wrench": "invaders-app",
  "mines.wrench": "mines-app",
  "pinball.wrench": "pinball",
  "reversi.wrench": "reversi",
  "walls.wrench": "walls-app",
};
const NEW_GAME_FILES = new Set(Object.keys(WINDOW_TARGETS));

/** Upgrade the preview's seeded v10 game copies in place, preserving edits. */
async function upgradeSeededGame(path: string, source: string): Promise<void> {
  let current: string;
  try {
    current = await readText(path);
  } catch {
    return; // A user's replacement file cannot block desktop seeding.
  }
  if (!current.startsWith("version: 10\n")) return;
  const target = WINDOW_TARGETS[source];
  if (!target) return;
  const next = current
    .replace(/^version: 10\n/, "version: 11\n")
    .replace(/^  startup: [^\n]+\n/m, `  defaultTarget: ${target}\n`)
    .replace(/^  app:\n    kind: wallpaper\n/m, "  app:\n");
  try {
    const { parseProject } = await import("../../sdk/wren/runtime/project-model.ts");
    if (parseProject(next).project.defaultTarget !== target) return;
  } catch {
    return; // A customized project that cannot migrate stays untouched.
  }
  await patch(path, { body: next });
}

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

/** Remove only untouched copies of the retired Reaction Test example. */
async function retireReactionTest(): Promise<void> {
  for (const path of [
    `${EXAMPLES_FOLDER}/Games/Reaction Test.wrench`,
    `${EXAMPLES_FOLDER}/reaction-test.wrench`,
  ]) {
    if ((await stat(path))?.type !== "wrench") continue;
    let body: string;
    try {
      body = await readText(path);
    } catch {
      continue;
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (hash === RETIRED_REACTION_TEST_HASH) await remove(path);
  }
}

/** Add the shipped Help resource to existing examples without replacing code
 * or a Help document the owner already added. */
async function addGameHelp(
  path: string,
  source: string,
  assets: UiEnvironment["services"]["assets"],
): Promise<void> {
  const { parseProject, projectResource, serializeProject } =
    await import("../../sdk/wren/runtime/project-model.ts");
  let current;
  try {
    current = parseProject(await readText(path));
  } catch {
    return; // Leave a customized or unreadable project untouched.
  }
  const existingHelp = current.resources?.find((resource) => resource.name === "Help.md");
  if (existingHelp?.text !== undefined) return;
  if (existingHelp) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(projectResource(current, "Help.md")!);
    } catch {
      // Leave a custom non-text resource alone.
      return;
    }
    await patch(path, {
      body: serializeProject({
        ...current,
        resources: current.resources?.map((resource) =>
          resource.name === "Help.md" ? { name: "Help.md", text } : resource,
        ),
      }),
    });
    return;
  }
  const bundled = parseProject(
    new TextDecoder().decode(await assets.read(`apps/wrench/samples/${source}`)),
  );
  const help = bundled.resources?.find((resource) => resource.name === "Help.md");
  if (!help) throw new Error(`${source} has no Help.md resource`);
  await patch(path, {
    body: serializeProject({ ...current, resources: [...(current.resources ?? []), help] }),
  });
}

/** Copy every shipped project into the VFS once. Older versions used flat
 * filenames or four category folders; move their files to preserve edits.
 * Existing copies survive; v10 game copies get only the v11 metadata update.
 * A failed asset read leaves the seed retryable. */
export async function seedWrenchExamples(
  assets: UiEnvironment["services"]["assets"],
  storage: { read(key: string): string | null; write(key: string, value: string): void },
): Promise<void> {
  const stored = storage.read(EXAMPLES_SEED_KEY);
  if (stored === SEED_VERSION) return;
  if (stored !== null) await retireReactionTest();
  await ensureFolder(EXAMPLES_FOLDER);
  for (const category of SAMPLE_CATEGORIES)
    await ensureFolder(`${EXAMPLES_FOLDER}/${category.label}`);
  const files = new Map<string, { source: string; previousPaths?: string[]; game?: boolean }>();
  for (const sample of SAMPLES) {
    files.set(examplePath(sample), {
      source: sample.file,
      previousPaths: [version2Path(sample), `${EXAMPLES_FOLDER}/${sample.file}`],
      game: sample.category === "games",
    });
    for (const [path, source] of Object.entries(sample.libraries ?? {}))
      files.set(path, { source });
  }
  for (const [path, { source, previousPaths, game }] of files) {
    const existing = await stat(path);
    if (existing) {
      if (existing.type === "wrench" && NEW_GAME_FILES.has(source))
        await upgradeSeededGame(path, source);
      if (stored !== null && existing.type === "wrench" && game)
        await addGameHelp(path, source, assets);
      continue;
    }
    await ensureFolder(path.slice(0, path.lastIndexOf("/")));
    let moved = false;
    for (const oldPath of previousPaths ?? []) {
      if (oldPath === path || !(await stat(oldPath))) continue;
      await move(oldPath, path);
      moved = true;
      break;
    }
    if (moved) {
      if (stored !== null && game) await addGameHelp(path, source, assets);
      continue;
    }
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
