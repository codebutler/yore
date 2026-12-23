// "Open With…" dialog — shown when the user opens a file the system has no
// default handler for, or asks for another ("Open With ▸ Other…", where the
// system remembers the choice: "Always use this" then sets it). Lists every app that can structurally open a file
// (declares opens / openMimes / openExts / secondaryOpens), lets the user
// pick one, and routes through openEntryWith → the app's openFile(). A
// "Save to Disk" escape hatch downloads the bytes for genuinely binary
// files. This replaces the old silent browser-download fallback in
// file-opener.js — an unknown double-click now asks instead of downloading.

import { propertyAt } from "../../sdk/std/record.ts";
import { APPS, type AppManifest } from "../../sdk/system/apps.ts";
import { alertDialog, customDialog, type DialogParent } from "../../sdk/system/dialog.ts";
import {
  openEntryWith,
  candidateAppsFor,
  type OpenableEntry as FileOpenerEntry,
} from "../../sdk/system/files/internal/file-opener.ts";
import {
  Box,
  Checkbox,
  Icon,
  run,
  signal,
  computed,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { fileOpenersHost, type FileOpenersHost } from "../../sdk/platform/file-openers.ts";
import { detectEntry } from "../../sdk/system/files/internal/type-detect.ts";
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

function entryName(
  entry: Pick<OpenableEntry, "label" | "origName" | "name"> | null | undefined,
): string {
  // `label` is `unknown` on the shared entry shape — coerce to a display string.
  const label: unknown = entry?.label || entry?.origName || entry?.name || "this file";
  return String(label);
}

async function saveToDisk(entry: Pick<OpenableEntry, "path" | "origName" | "name">) {
  const { readURL } = await import("../../sdk/system/files.ts");
  const url = await readURL(entry.path).catch(() => null);
  if (!url) return;
  downloadUrl(url, entry.origName || entry.name || "file");
}

/** What the content of `entry` says it is, when the name says nothing. */
async function contentType(
  entry: FileOpenerEntry,
  system: FileOpenersHost,
): Promise<{ mime?: string }> {
  if (system.kindOf?.({ name: entry.origName || entry.name || "" })) return {};
  const mime = (await detectEntry(entry).catch(() => null))?.mime;
  return mime ? { mime } : {};
}

// Show the picker for `entry`. Candidate handlers (default + secondary) sort
// to the top and the first is pre-selected; every other file-capable app
// follows, alphabetically. OK opens with the selection; "Save to Disk"
// downloads; Cancel/Escape does nothing.
// `parent` is the window the file was opened from (a Filer folder); a desktop
// double-click has no window and keeps the centered screen modal.
export async function openWithDialog(
  entry: FileOpenerEntry | null | undefined,
  parent: DialogParent = null,
): Promise<void> {
  if (!entry || entry.path == null) return;
  // Past the guard, `path` is concrete — narrow to the dialog's local shape.
  const withPath = entry as OpenableEntry;

  // Candidate handlers first (these actually claim the entry), then the rest
  // of the file-capable apps so the user can still force-open with anything.
  const candidates = (await candidateAppsFor(entry)).filter((c) => propertyAt(AppsMap, c.id));
  const seen = new Set(candidates.map((c) => c.id));
  const rest = fileCapableApps()
    .filter((a) => !seen.has(a.id))
    .sort((a, b) => a.label.localeCompare(b.label));
  const apps = [...candidates.map((c) => ({ id: c.id, label: c.label, icon: c.icon })), ...rest];

  const system = fileOpenersHost();
  const kind =
    entry.type === "file" && system?.kindOf
      ? system.kindOf({
          name: entry.origName || entry.name || "",
          ...(await contentType(entry, system)),
        })
      : null;

  const intro = new Text(
    ...(candidates.length
      ? ["Choose an application to open ", run(entryName(entry)).bold(), " with:"]
      : [
          "There’s no app set to open ",
          run(entryName(entry)).bold(),
          ". Choose an application to open it with:",
        ]),
  )
    .mB(10)
    .maxW(320)
    .lineHeight(1.35)
    .wordBreak("break-word");

  const list = new Box().maxH(260).scrollY().border(fg(0.25)).background(bgInput());
  const always = signal(false);
  const body = new Box().child(intro).child(list);
  if (kind)
    body.child(
      new Checkbox(`Always use it for this kind of file (${kind.label})`)
        .bindChecked(always)
        .onChange((on) => {
          always.set(on);
        })
        .mT(8)
        .maxW(320),
    );

  const selectedId = signal<string | null>(apps[0]?.id || null);

  if (!apps.length) {
    list.child(
      new Text("No applications can open this file.").style("inline").p(8).opacity(0.7).italic(),
    );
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
      .child(new Text(app.label).style("inline"))
      .hover(new Style().background(fg(0.08)))
      .bindSelected(computed(() => selectedId.get() === app.id))
      .selectedStyle(new Style().background(accent(0.3)))
      .onClick(() => {
        selectedId.set(app.id);
      });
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
    // A file on a real disk is saved already.
    ...(system ? {} : { extraButtons: [{ label: "Save to Disk", value: "__save" }] }),
    // Sheets onto the folder window the file was opened from; a desktop or URL
    // open passes no parent and this stays a centered screen modal.
  });
  acceptDialog = () => {
    dialog.accept();
  };
  const result = await dialog.result();

  if (result === "__save") return saveToDisk(withPath);
  const selected = selectedId.get();
  if (result === true && selected) {
    let unkept: Error | null = null;
    try {
      if (always.get()) kind?.openWith(selected);
    } catch (error) {
      unkept = error instanceof Error ? error : new Error(String(error));
    }
    await openEntryWith(selected, entry, parent);
    if (unkept)
      await alertDialog(`The program is not kept for the next time: ${unkept.message}`, {
        title: "Open With",
      });
  }
}
