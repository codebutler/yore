// Preserve installed projects from the old writable /Apps mount and decode
// Wap files. Bundled files now come from the read-only app volume.

import {
  copy,
  folder,
  list,
  mkdir,
  move,
  patch,
  readText,
  remove,
  stat,
  type FileEntry,
} from "../sdk/system/files.ts";
import { isUnknownArray } from "../sdk/std/array.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { wapPresentation } from "./wap-presentation.ts";
import { checkMayStart } from "../sdk/system/scripting/internal/script-run.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";
import type { BundledWap } from "../sdk/system/apps/internal/app-volumes.ts";
import {
  installedAppsRoot,
  installedAppPath,
  installedStorePath,
} from "../sdk/system/apps/installed-paths.ts";

// Previous releases installed the non-game examples as apps. Keep this
// migration scoped to those exact shipped paths and sources, so a user app
// with the same name is never removed.
const RETIRED_EXAMPLES: readonly [string, string][] = [
  ["Telnet", "telnet"],
  ["Teapot", "teapot"],
  ["Hello", "hello"],
  ["Bill Splitter", "bill-splitter"],
  ["Stopwatch", "stopwatch"],
  ["Countdown", "countdown"],
  ["Address Book", "address-book"],
  ["Analog Clock", "analog-clock"],
  ["Life", "life"],
  ["Warp", "warp"],
  ["Bouncing Shapes", "bouncing-shapes"],
  ["Oscilloscope", "oscilloscope"],
  ["Dinner Review", "dinner-review"],
  ["Drag and Drop", "drag-and-drop"],
  ["Glyph Finder", "glyph-finder"],
  ["Beat Box", "beat-box"],
  ["Tasks (Form)", "tasks-form"],
  ["Tasks (Code)", "tasks-code"],
  ["Front Porch", "front-porch"],
  ["Shelf", "shelf"],
  ["Desk Setup", "desk-setup"],
  ["Chat Room", "chat-room"],
  ["Hashtag Wall", "hashtag-wall"],
  ["Note to Self", "note-to-self"],
  ["Signature", "signature"],
  ["Notes", "notes"],
  ["Sketchbook", "sketchbook"],
  ["Flashcards", "flashcards"],
  ["Ledger", "ledger"],
];

// Older VFS records can contain foreign metadata. Retain their native String
// conversion, including custom coercion and failures, at this migration boundary.
function legacyRecordText(value: unknown): string {
  return String(value);
}

async function digest(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function* filesUnder(root: string): AsyncGenerator<FileEntry> {
  for (const entry of await list(root).catch(() => [])) {
    if (!entry.path) continue;
    if (entry.type === "folder") yield* filesUnder(entry.path);
    else yield entry;
  }
}

/** Move older extension files inside the install store, retaining their YAML. */
export async function migrateLegacyWrapFiles(bundledWaps: readonly BundledWap[]): Promise<void> {
  const moved = new Map<string, string>();
  for await (const entry of filesUnder(installedAppsRoot())) {
    const oldPath = entry.path;
    if (entry.type !== "wrap" || !oldPath?.endsWith(".wrap")) continue;
    const path = oldPath.slice(0, -5) + ".wap";
    if (await stat(path)) continue;
    await move(oldPath, path);
    const visible = installedAppPath(path);
    const shipped = bundledWaps.find((project) => project.path === visible);
    const oldSource = shipped?.url.replace(/\.wap$/, ".wrap");
    await patch(path, {
      type: "wap",
      mime: "application/x-yore-wap",
      ...(shipped && entry.shippedSource === oldSource ? { shippedSource: shipped.url } : {}),
    });
    moved.set(installedAppPath(oldPath), visible);
  }
  if (!moved.size) return;
  for await (const entry of filesUnder(folder("home"))) {
    if ((entry.type !== "alias" && entry.type !== "shortcut") || !entry.path) continue;
    const target = moved.get(legacyRecordText(entry.target ?? ""));
    if (target) await patch(entry.path, { target });
  }
  const recentsKey = "yore.document.recents:Wrench";
  try {
    const recents: unknown = JSON.parse(readLocalStorage(recentsKey) ?? "[]");
    if (isUnknownArray(recents)) {
      // Map lookup accepts arbitrary keys without coercing legacy recent items.
      const replacements: ReadonlyMap<unknown, string> = moved;
      const updated = recents.map((path) => replacements.get(path) ?? path);
      if (updated.some((path, index) => path !== recents[index]))
        writeLocalStorage(recentsKey, JSON.stringify(updated));
    }
  } catch {
    // Leave a damaged recents list to the document store's existing fallback.
  }
}

/** Wrench's folder in Documents, where a recovered project is kept. */
function wrenchDocuments(): string {
  return `${folder("documents")}/Wrench`;
}

async function recoverProject(path: string, title: string, into: string): Promise<void> {
  await mkdir(wrenchDocuments());
  await mkdir(into);
  let destination = `${into}/${title}.wrench`;
  for (let suffix = 2; await stat(destination); suffix++)
    destination = `${into}/${title} (${String(suffix)}).wrench`;
  await copy(path, destination);
  await patch(destination, {
    type: "wrench",
    launchable: false,
    shippedSource: null,
    shippedHash: null,
  });
}

/** Retire old seeded files; bundled originals are now read directly. */
export async function seedShippedWraps(bundledWaps: readonly BundledWap[]): Promise<void> {
  const installedRoot = installedAppsRoot();
  await mkdir(installedRoot);
  if (!(await stat(installedRoot))?.hidden) await patch(installedRoot, { hidden: true });
  await migrateLegacyWrapFiles(bundledWaps);
  for (const [title, source] of RETIRED_EXAMPLES) {
    const oldPath = `${installedRoot}${source === "life" || source === "warp" ? "/Studio" : ""}/${title}`;
    const path = (await stat(oldPath + ".wap")) ? oldPath + ".wap" : oldPath + ".wrap";
    const prior = await stat(path);
    if (
      typeof prior?.shippedSource === "string" &&
      prior.shippedSource.endsWith(`/apps/wrench/samples/${source}.wrench`)
    ) {
      const edited =
        !prior.shippedHash ||
        (await digest(legacyRecordText(prior.body ?? ""))) !== prior.shippedHash;
      if (edited) await recoverProject(path, title, `${wrenchDocuments()}/Retired Examples`);
      await remove(path);
    }
  }
  for (const { path, url } of bundledWaps) {
    const installed = installedStorePath(path);
    const prior = await stat(installed);
    if (!prior) continue;
    const edited =
      prior.shippedSource !== url ||
      !prior.shippedHash ||
      (await digest(legacyRecordText(prior.body ?? ""))) !== prior.shippedHash;
    if (edited)
      await recoverProject(
        installed,
        path.slice(path.lastIndexOf("/") + 1, -4),
        `${wrenchDocuments()}/Recovered Apps`,
      );
    await remove(installed);
  }
}

/** Decode one file into registry rows and a Filer presentation. */
export async function decodeWrapFile(entry: FileEntry) {
  const path = entry.path;
  if (!path) throw new Error("Wrap file has no path.");
  const source = await readText(path);
  const project = parseProject(source);
  // Only the /Apps volume's bundled branch sets `shipped`; its installed
  // branch clears it, so a user's own file cannot claim it.
  const rows = installedWrapRows(path, project, undefined, entry.shipped === true, checkMayStart);
  if (rows.length === 0) throw new Error("No app entries declared.");
  return {
    revision: source,
    rows,
    presentation: wapPresentation(project),
  };
}
