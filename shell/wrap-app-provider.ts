// Preserve installed projects from the old writable /Apps mount and decode
// Wap files. Bundled files now come from the read-only app volume.

import {
  copy,
  list,
  mkdir,
  move,
  patch,
  readText,
  remove,
  stat,
  type FileEntry,
} from "../sdk/system/files.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";
import {
  INSTALLED_APPS_ROOT,
  installedAppPath,
  installedStorePath,
} from "../sdk/system/apps/installed-paths.ts";
export { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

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

async function digest(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function* filesUnder(folder: string): AsyncGenerator<FileEntry> {
  for (const entry of await list(folder).catch(() => [])) {
    if (!entry.path) continue;
    if (entry.type === "folder") yield* filesUnder(entry.path);
    else yield entry;
  }
}

/** Move older extension files inside the install store, retaining their YAML. */
export async function migrateLegacyWrapFiles(): Promise<void> {
  const moved = new Map<string, string>();
  for await (const entry of filesUnder(INSTALLED_APPS_ROOT)) {
    const oldPath = entry.path;
    if (entry.type !== "wrap" || !oldPath?.endsWith(".wrap")) continue;
    const path = oldPath.slice(0, -5) + ".wap";
    if (await stat(path)) continue;
    await move(oldPath, path);
    const visible = installedAppPath(path);
    const shipped = SHIPPED_WRAP_PROJECTS.find((project) => project.path === visible);
    const oldSource = shipped?.url.replace(/\.wap$/, ".wrap");
    await patch(path, {
      type: "wap",
      mime: "application/x-yore-wap",
      ...(shipped && entry.shippedSource === oldSource ? { shippedSource: shipped.url } : {}),
    });
    moved.set(installedAppPath(oldPath), visible);
  }
  if (!moved.size) return;
  for await (const entry of filesUnder("/Home")) {
    if ((entry.type !== "alias" && entry.type !== "shortcut") || !entry.path) continue;
    const target = moved.get(String(entry.target ?? ""));
    if (target) await patch(entry.path, { target });
  }
  const recentsKey = "yore.document.recents:Wrench";
  try {
    const recents = JSON.parse(readLocalStorage(recentsKey) ?? "[]");
    if (Array.isArray(recents)) {
      const updated = recents.map((path) => moved.get(path) ?? path);
      if (updated.some((path, index) => path !== recents[index]))
        writeLocalStorage(recentsKey, JSON.stringify(updated));
    }
  } catch {
    // Leave a damaged recents list to the document store's existing fallback.
  }
}

async function recoverProject(path: string, title: string, folder: string): Promise<void> {
  await mkdir("/Home/Documents/Wrench");
  await mkdir(folder);
  let destination = `${folder}/${title}.wrench`;
  for (let suffix = 2; await stat(destination); suffix++)
    destination = `${folder}/${title} (${suffix}).wrench`;
  await copy(path, destination);
  await patch(destination, {
    type: "wrench",
    launchable: false,
    shippedSource: null,
    shippedHash: null,
  });
}

/** Retire old seeded files; bundled originals are now read directly. */
export async function seedShippedWraps(): Promise<void> {
  await mkdir(INSTALLED_APPS_ROOT);
  if (!(await stat(INSTALLED_APPS_ROOT))?.hidden)
    await patch(INSTALLED_APPS_ROOT, { hidden: true });
  await migrateLegacyWrapFiles();
  for (const [title, source] of RETIRED_EXAMPLES) {
    const oldPath = `${INSTALLED_APPS_ROOT}${source === "life" || source === "warp" ? "/Studio" : ""}/${title}`;
    const path = (await stat(oldPath + ".wap")) ? oldPath + ".wap" : oldPath + ".wrap";
    const prior = await stat(path);
    if (
      typeof prior?.shippedSource === "string" &&
      prior.shippedSource.endsWith(`/apps/wrench/samples/${source}.wrench`)
    ) {
      const edited =
        !prior.shippedHash || (await digest(String(prior.body ?? ""))) !== prior.shippedHash;
      if (edited) await recoverProject(path, title, "/Home/Documents/Wrench/Retired Examples");
      await remove(path);
    }
  }
  for (const { path, url } of SHIPPED_WRAP_PROJECTS) {
    const installed = installedStorePath(path);
    const prior = await stat(installed);
    if (!prior) continue;
    const edited =
      prior.shippedSource !== url ||
      !prior.shippedHash ||
      (await digest(String(prior.body ?? ""))) !== prior.shippedHash;
    if (edited)
      await recoverProject(
        installed,
        path.slice(path.lastIndexOf("/") + 1, -4),
        "/Home/Documents/Wrench/Recovered Apps",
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
  const rows = installedWrapRows(path, project);
  if (rows.length === 0) throw new Error("No app entries declared.");
  const target =
    project.project.app.entries.find((item) => item.category === "game" && item.kind === "app") ??
    project.project.app.entries.find((item) => item.id === project.project.defaultTarget) ??
    project.project.app.entries[0];
  const icon = project.project.icon;
  const iconBase = icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench";
  return {
    revision: source,
    rows,
    presentation: {
      appId: target?.id,
      launchable: true,
      label: project.project.name,
      icon: { base: iconBase },
      appError: null,
    },
  };
}
