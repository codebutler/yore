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
export async function openFile(entry: { path?: string } | null | undefined): Promise<void> {
  await openFiler(entry?.path || "/");
}

/** yfp://<host>/<path> → /Neighbors/<host>/<path> (Yore File Protocol);
 *  file:///<path> → that file shown, selected, in its folder's window. A
 *  link may come from anyone's document, so it never runs what it names (an
 *  app, a program): the user opens it from Filer as they would any file. */
export async function openUrl(url: URL | string): Promise<void> {
  const u = typeof url === "string" ? new URL(url) : url;
  if (u.protocol === "file:") {
    const path = filePathOfUrl(u);
    // A link into Neighbors is an explicit open: connect and mount first.
    if (path?.startsWith("/Neighbors/") && !(await readyNeighborPath(path))) return;
    const entry = path ? await stat(path) : null;
    if (!entry || !path) {
      await alertDialog(`“${path ?? u.href}” isn’t on this computer any more.`, {
        title: "Can’t open",
      });
      return;
    }
    if (entry.type === "folder") await openFiler(path);
    else await openFiler(path.slice(0, path.lastIndexOf("/")) || "/", undefined, path);
    return;
  }
  if (u.protocol === "afp:") {
    // afp://<Mac>/<volume>/<path>: each segment one Mac name.
    const raw = u.href.slice("afp://".length);
    const [hostPart = "", ...segments] = raw.split("/");
    const decode = (part: string) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    };
    const { afpPath } = await import("../../sdk/system/neighbors.ts");
    const path = afpPath(decode(hostPart), segments.map(decode));
    if (path !== "/Neighbors" && !(await readyNeighborPath(path))) return;
    void openFiler(path);
    return;
  }
  if (u.protocol === "smb:") {
    // smb://<host>/<share>/<path>: Windows/Samba host in Neighbors.
    const raw = u.href.slice("smb://".length);
    const [hostPart = "", ...segments] = raw.split("/");
    const decode = (part: string) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    };
    const { smbPath } = await import("../../sdk/system/neighbors.ts");
    const path = smbPath(decode(hostPart), segments.map(decode));
    if (path !== "/Neighbors" && !(await readyNeighborPath(path))) return;
    void openFiler(path);
    return;
  }
  const host = decodeURIComponent(u.hostname || u.host || "").replace(/\.$/, "");
  let rest = decodeURIComponent(u.pathname || "/");
  if (!rest.startsWith("/")) rest = "/" + rest;
  if (rest === "/") rest = "";
  // Loaded here, not at the top: Filer itself never needs the YoreNet stack.
  const { yfpPath } = await import("../../sdk/system/neighbors.ts");
  const path = yfpPath(host, rest);
  // Following the link is the explicit action that connects the peer and
  // mounts its share; when that fails, the peer's folder says why.
  if (!(await readyNeighborPath(path))) return;
  await openFiler(path);
}

/** Connects and mounts what a /Neighbors path needs for an explicit open;
 *  on failure opens the host's folder (its state panel), or Neighbors when
 *  the host is not on the network, and answers false. */
async function readyNeighborPath(path: string): Promise<boolean> {
  const { ensureMounted } = await import("../../sdk/system/neighbors.ts");
  const outcome = await ensureMounted(path);
  if ("ok" in outcome) return true;
  if ("error" in outcome) await openFiler(outcome.hostPath ?? "/Neighbors");
  return false;
}

// "Filer.showDesktop()" verb — minimise every visible window so the
// desktop is uncovered. Matches the macOS Finder behaviour from the
// cross-app scripting demos in docs/cross-app-scripting.md.
export const showDesktop = domShowDesktop;

export const moveToTrash = domMoveToTrash;
