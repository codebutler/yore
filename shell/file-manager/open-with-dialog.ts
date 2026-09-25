// "Open With…" dialog — shown when the user opens a file the system has no
// default handler for. Lists every app that can structurally open a file
// (declares opens / openMimes / openExts / secondaryOpens), lets the user
// pick one, and routes through openEntryWith → the app's openFile(). A
// "Save to Disk" escape hatch downloads the bytes for genuinely binary
// files. This replaces the old silent browser-download fallback in
// file-opener.js — an unknown double-click now asks instead of downloading.

import { APPS, type AppManifest } from "../../sdk/system/apps.ts";
import { type DialogParent } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import {
  openEntryWith,
  candidateAppsFor,
  type OpenableEntry as FileOpenerEntry,
} from "../../sdk/system/files/internal/file-opener.ts";
import {
  Box,
  Span,
  Bold,
  Icon,
  signal,
  computed,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
} from "../../sdk/gui/toolkit.ts";
import { downloadUrl } from "../../sdk/platform/files.ts";

// APPS' registry-entry shape varies per app (opens/openMimes/openExts/
// secondaryOpens are declared ad hoc per entry, not a uniform interface) —
// index it loosely here rather than fighting the giant inferred union.
const AppsMap: Record<string, AppManifest> = APPS;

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
  const { readURL } = await import("../../sdk/system/files.ts");
  const url = await readURL(entry.path).catch(() => null);
  if (!url) return;
  downloadUrl(url, entry.origName || entry.name || "file");
}

// Show the picker for `entry`. Candidate handlers (default + secondary) sort
// to the top and the first is pre-selected; every other file-capable app
// follows, alphabetically. OK opens with the selection; "Save to Disk"
// downloads; Cancel/Escape does nothing.
// `parent` is the window the file was opened from (a Filer folder); a desktop
// double-click has no window and keeps the centered screen modal.
export async function openWithDialog(
  entry: FileOpenerEntry,
  parent: DialogParent = null,
): Promise<void> {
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

  const intro = new Box()
    .flexRow()
    .flexWrap("wrap")
    .mB(10)
    .maxW(320)
    .lineHeight(1.35)
    .child(new Span("There’s no app set to open "))
    .child(new Bold(entryName(entry)).wordBreak("break-all"))
    .child(new Span(". Choose an application to open it with:"));

  const list = new Box().maxH(260).scrollY().border(fg(0.25)).bg(bgInput());
  const body = new Box().child(intro).child(list);

  const selectedId = signal<string | null>(apps[0]?.id || null);

  if (!apps.length) {
    list.child(new Span("No applications can open this file.").p(8).opacity(0.7).italic());
  }

  let acceptDialog = () => {};
  for (const app of apps) {
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(8)
      .padX(8)
      .padY(4)
      .cursor("pointer")
      .child(new Icon((app.icon || "px-file").replace(/^px-/, "")).size(18).flexNone())
      .child(new Span(app.label))
      .hover((style) => style.bg(fg(0.08)))
      .selected(
        computed(() => selectedId.get() === app.id),
        (style) => style.bg(accent(0.3)),
      )
      .onClick(() => selectedId.set(app.id));
    // Double-click opens immediately through the dialog's retained primary
    // control, without querying its rendered button.
    row.onDoubleClick(() => {
      selectedId.set(app.id);
      acceptDialog();
    });
    list.child(row);
  }

  const dialog = customDialog({
    parent,
    title: "Open With",
    body,
    okLabel: "Open",
    extraButtons: [{ label: "Save to Disk", value: "__save" }],
    windowClass: "yore-open-with",
    // Sheets onto the folder window the file was opened from; a desktop or URL
    // open passes no parent and this stays a centered screen modal.
  });
  acceptDialog = () => dialog.accept();
  const result = await dialog.result();

  if (result === "__save") return saveToDisk(withPath);
  const selected = selectedId.get();
  if (result === true && selected) {
    await openEntryWith(selected, entry, parent);
  }
}
