// Filer — single-pane folder browser. Multi-window (new window per launch
// unless one already shows the target folder — see filer-window.ts's
// `openFiler`), so this file has no `create()` factory: like the classic
// app, the module itself is the registry's instance (module-level
// show/hide/isVisible/openFile). Every DOM-owning piece (mounting,
// path-bar/folder-view adoption, followById, the key handler, Find) lives
// in filer-window.ts (the typed successor to the retired dom-host.js — the
// last plain-.js dom-host in the codebase); the reactive window lives in
// view.ts.

import {
  openFiler,
  moveToTrash as domMoveToTrash,
  showDesktop as domShowDesktop,
} from "./filer-window.ts";
import { openEntry as openFileEntry } from "../../../sdk/system/files/internal/file-opener.ts";

// Generic file-open dispatch (folder-view.js calls the real file-opener
// directly for non-folder rows; this re-export matches the classic
// index.js's public surface — `openEntry` there was `openFileEntry`
// too, NOT `openFiler`, which only opens FOLDERS).
export const openEntry = openFileEntry;

// Standardized registry surface. Filer is multi-instance — show() always
// opens a new window at /. hide()/isVisible() are no-ops (matches the
// classic contract: there is no single "the" Filer window to hide).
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

/** yfp://<host>/<path> → /Neighbors/<host>/<path> (Yore File Protocol). */
export function openUrl(url: URL | string): void {
  const u = typeof url === "string" ? new URL(url) : url;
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
