// pc-os/open — open a file in its OWNING app. The host resolves the owner app
// (by file extension, falling back to the VFS record type) and launches it with
// the path via the cross-app launch-argument seam (launchApp(id, path) → the
// app's onOpen handler). This is the NARROW privilege a regular app gets: it can
// "open a file" but cannot pick or launch an arbitrary app — the resolver chooses
// the target. A file with no registered owner is a logged no-op.
//
// HOST REALM: a thin host-side facade (it calls the same wired launch the chrome
// pc-os/apps uses + reads the v1 VFS stat). Only a plain string crosses the membrane.
import { launch } from "/js/runtime/capabilities/apps.ts";
import { stat } from "/legacy/vfs/index.js";

// File extension → owner app id. ONLY apps that consume pc-os/lifecycle.onOpen
// (so the launched app actually opens the file) belong here.
const OWNER_BY_EXT: Record<string, string> = {
  pdf: "viewer",
  txt: "text",
  md: "text",
  log: "text",
  json: "text",
};

// VFS record type → owner app id — the fallback for document records that carry
// no file extension (e.g. a Page document, type "page"). Resolved via stat().
const OWNER_BY_TYPE: Record<string, string> = {
  page: "page",
};

function ownerByExt(path: string): string | undefined {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  return OWNER_BY_EXT[ext];
}

/**
 * Open a file in its owning app. Resolves the owner first by extension, then by
 * the VFS record type, and launches it with the path; a file with no registered
 * owner is a no-op (logged).
 */
export async function open(path: string): Promise<void> {
  const byExt = ownerByExt(path);
  if (byExt) { launch(byExt, path); return; }
  try {
    const s = await stat(path);
    const type = s && typeof s === "object" && "type" in s && typeof s.type === "string" ? s.type : "";
    const byType = OWNER_BY_TYPE[type];
    if (byType) { launch(byType, path); return; }
  } catch { /* unreadable — fall through to the no-op */ }
  console.warn(`[open] no app registered to open ${path}`);
}

/** Whether a file's EXTENSION maps to an owning app (sync; the type fallback in
 *  open() is async and not reflected here). Filer can gate UI on this. */
export function canOpen(path: string): boolean {
  return ownerByExt(path) !== undefined;
}
