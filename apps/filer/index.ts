// Filer — a multi-window folder browser. Each window has its own folder tabs,
// dockable panels and navigation state. Desktop file opens still create or
// reuse a separate window for their target folder. The module is the
// registry's multi-instance surface; filer-window.ts owns each window's
// lifecycle and view.ts builds its retained toolkit chrome.

import {
  openFiler,
  moveToTrash as domMoveToTrash,
  showDesktop as domShowDesktop,
} from "./filer-window.ts";
import { openEntry as openFileEntry } from "../../sdk/system/files/internal/file-opener.ts";
import { stat } from "../../sdk/system/files.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { filePathOfUrl } from "./file-url.ts";

// Generic file-open dispatch (folder-view.js calls the real file-opener
// directly for non-folder rows; this re-export matches the classic
// index.js's public surface — `openEntry` there was `openFileEntry`
// too, NOT `openFiler`, which only opens FOLDERS).
export const openEntry = openFileEntry;

// Standardized registry surface. Filer is multi-instance; there is no single
// window for hide()/isVisible() to control.
export function show(): Promise<unknown> {
  return openFiler("/");
}
export function hide(): void {
  /* no-op — multi-instance */
}
export function isVisible(): boolean {
  return false;
}

// File-opener entry point. Called by file-opener.js when a `folder` entry
// is double-clicked.
export function openFile(entry: { path?: string } | null | undefined): void {
  void openFiler(entry?.path || "/");
}

/** yfp://<host>/<path> → /Neighbors/<host>/<path> (Yore File Protocol);
 *  file:///<path> → that file, opened with its default app. */
export async function openUrl(url: URL | string): Promise<void> {
  const u = typeof url === "string" ? new URL(url) : url;
  if (u.protocol === "file:") {
    const path = filePathOfUrl(u);
    const entry = path ? await stat(path) : null;
    if (!entry) {
      await alertDialog(`“${path ?? u.href}” isn’t on this computer any more.`, {
        title: "Can’t open",
      });
      return;
    }
    await openFileEntry(entry);
    return;
  }
  const host = decodeURIComponent(u.hostname || u.host || "").replace(/\.$/, "");
  let rest = decodeURIComponent(u.pathname || "/");
  if (!rest.startsWith("/")) rest = "/" + rest;
  if (rest === "/") rest = "";
  const path = host ? `/Neighbors/${host}${rest}` : "/Neighbors";
  void openFiler(path);
}

// "Filer.showDesktop()" verb — minimise every visible window so the
// desktop is uncovered. Matches the macOS Finder behaviour from the
// cross-app scripting demos in docs/cross-app-scripting.md.
export const showDesktop = domShowDesktop;

export const moveToTrash = domMoveToTrash;
