// "Open With…" dialog — shown when the user opens a file the system has no
// default handler for. Lists every app that can structurally open a file
// (declares opens / openMimes / openExts / secondaryOpens), lets the user
// pick one, and routes through openEntryWith → the app's openFile(). A
// "Save to Disk" escape hatch downloads the bytes for genuinely binary
// files. This replaces the old silent browser-download fallback in
// file-opener.js — an unknown double-click now asks instead of downloading.

import { APPS } from "./app-registry.ts";
import { customDialog } from "./dialog.ts";
import {
  openEntryWith,
  candidateAppsFor,
  type OpenableEntry as FileOpenerEntry,
} from "./file-opener.ts";
import { paintGlyph } from "./icon-glyph.ts";
import { iconsSheet as sharedIconsSheet } from "./base-sheet.ts";

const iconsSheet = sharedIconsSheet();

const listSheet = new CSSStyleSheet();
listSheet.replaceSync(`
  .ow-intro { margin: 0 0 10px; max-width: 320px; line-height: 1.35; }
  .ow-intro b { word-break: break-all; }
  .ow-list {
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid rgb(var(--c-fg) / 0.25);
    background: var(--bg-input);
  }
  .ow-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 8px;
    cursor: var(--cursor-pointer);
    user-select: none;
  }
  .ow-row:hover { background: rgb(var(--c-fg) / 0.08); }
  .ow-row.is-selected { background: rgb(var(--c-accent) / 0.3); }
  .ow-row .px-icon { width: 18px; height: 18px; flex: 0 0 18px; }
  .ow-empty { padding: 8px; opacity: 0.7; font-style: italic; }
`);

// APPS' registry-entry shape varies per app (opens/openMimes/openExts/
// secondaryOpens are declared ad hoc per entry, not a uniform interface) —
// index it loosely here rather than fighting the giant inferred union.
interface AppRegistryEntry {
  kind?: string;
  label?: string;
  icon?: string | null;
  opens?: unknown[];
  openMimes?: unknown[];
  openExts?: unknown[];
  secondaryOpens?: unknown[];
}
const AppsMap: Record<string, AppRegistryEntry> = APPS;

// Apps that can structurally open a file — anything declaring a file-handler
// binding. Self-opening kinds (wallpaper/saver) never open files.
function fileCapableApps() {
  return Object.entries(AppsMap)
    .filter(
      ([, app]) =>
        app.kind === "app" &&
        ((Array.isArray(app.opens) && app.opens.length) ||
          (Array.isArray(app.openMimes) && app.openMimes.length) ||
          (Array.isArray(app.openExts) && app.openExts.length) ||
          (Array.isArray(app.secondaryOpens) && app.secondaryOpens.length)),
    )
    .map(([id, app]) => ({ id, label: app.label || id, icon: app.icon || null }));
}

// The VFS entry shapes this dialog deals with (file-opener.js is untyped
// JS) — only the fields this module actually reads.
// Same shape file-opener consumes (so entries pass straight through to
// candidateAppsFor/openEntryWith), but `path` is required here — this dialog
// only opens entries that have a concrete path.
interface OpenableEntry extends FileOpenerEntry {
  path: string;
}

function entryName(entry: Pick<OpenableEntry, "label" | "origName" | "name">): string {
  // `label` is `unknown` on the shared entry shape — coerce to a display string.
  return String(entry?.label || entry?.origName || entry?.name || "this file");
}

async function saveToDisk(entry: Pick<OpenableEntry, "path" | "origName" | "name">) {
  const { readURL } = await import("./vfs/index.ts");
  const url = await readURL(entry.path).catch(() => null);
  if (!url) return;
  const a = document.createElement("a");
  a.href = url;
  a.download = entry.origName || entry.name || "file";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Show the picker for `entry`. Candidate handlers (default + secondary) sort
// to the top and the first is pre-selected; every other file-capable app
// follows, alphabetically. OK opens with the selection; "Save to Disk"
// downloads; Cancel/Escape does nothing.
export async function openWithDialog(entry: FileOpenerEntry): Promise<void> {
  if (!entry || entry.path == null) return;
  // Past the guard, `path` is concrete — narrow to the dialog's local shape.
  const withPath = entry as OpenableEntry;

  // Candidate handlers first (these actually claim the entry), then the rest
  // of the file-capable apps so the user can still force-open with anything.
  const candidates = candidateAppsFor(entry).filter((c) => AppsMap[c.id]);
  const seen = new Set(candidates.map((c) => c.id));
  const rest = fileCapableApps()
    .filter((a) => !seen.has(a.id))
    .sort((a, b) => a.label.localeCompare(b.label));
  const apps = [...candidates.map((c) => ({ id: c.id, label: c.label, icon: c.icon })), ...rest];

  const body = document.createElement("div");

  const intro = document.createElement("p");
  intro.className = "ow-intro";
  intro.append("There’s no app set to open ");
  const strong = document.createElement("b");
  strong.textContent = entryName(entry);
  intro.append(strong, ". Choose an application to open it with:");
  body.appendChild(intro);

  const list = document.createElement("div");
  list.className = "ow-list";
  body.appendChild(list);

  let selectedId = apps[0]?.id || null;

  if (!apps.length) {
    const empty = document.createElement("div");
    empty.className = "ow-empty";
    empty.textContent = "No applications can open this file.";
    list.appendChild(empty);
  }

  for (const app of apps) {
    const row = document.createElement("div");
    row.className = "ow-row";
    row.dataset.id = app.id;
    if (app.id === selectedId) row.classList.add("is-selected");
    const glyph = document.createElement("span");
    paintGlyph(glyph, app.icon || "px-file");
    row.appendChild(glyph.firstChild || glyph);
    const label = document.createElement("span");
    label.textContent = app.label;
    row.appendChild(label);
    row.addEventListener("click", () => {
      selectedId = app.id;
      for (const r of list.querySelectorAll(".ow-row")) r.classList.remove("is-selected");
      row.classList.add("is-selected");
    });
    // Double-click opens immediately — click the dialog's real primary
    // button (a sibling in the same shadow root) so customDialog settles
    // through its own OK path; resolving a side promise would leave the
    // dialog mounted.
    row.addEventListener("dblclick", () => {
      selectedId = app.id;
      const root = row.getRootNode() as ShadowRoot | Document;
      const ok = root.querySelector?.(".yore-dialog-btn.primary") as HTMLElement | null;
      ok?.click();
    });
    list.appendChild(row);
  }

  const result = await customDialog({
    title: "Open With",
    body,
    okLabel: "Open",
    extraButtons: [{ label: "Save to Disk", value: "__save" }],
    styles: [iconsSheet, listSheet],
    windowClass: "yore-open-with",
    // customDialog defaults to a centered modal — correct here: this is a
    // system "which app?" prompt, not a sheet about the active window.
  });

  if (result === "__save") return saveToDisk(withPath);
  if (result === true && selectedId) {
    await openEntryWith(selectedId, entry);
  }
}
