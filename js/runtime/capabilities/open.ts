// pc-os/open — open a file in its OWNING app. The host resolves the owner app
// from the file's extension and launches it with the path (via the cross-app
// launch-argument seam, launchApp(id, path) → the app's onOpen handler). This is
// the NARROW privilege a regular app gets: it can "open a file" but cannot pick
// or launch an arbitrary app — the resolver chooses the target. Unmapped types
// are a logged no-op.
//
// HOST REALM: a thin host-side facade (it calls the same wired launch the chrome
// pc-os/apps uses). Only a plain string crosses the membrane.
import { launch } from "/js/runtime/capabilities/apps.ts";

// File extension → owner app id. ONLY apps that consume pc-os/lifecycle.onOpen
// (so the launched app actually opens the file) belong here — today the Viewer.
// Extend as the document apps (Text, Page) wire onOpen + the launch dedup gains
// per-file window identity.
const OWNER_BY_EXT: Record<string, string> = {
  pdf: "viewer",
  txt: "text",
  md: "text",
  log: "text",
  json: "text",
};

/**
 * Open a file in its owning app. Resolves the owner by extension and launches it
 * with the path; a type with no registered owner is a no-op (logged).
 */
export function open(path: string): void {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  const owner = OWNER_BY_EXT[ext];
  if (owner) launch(owner, path);
  else console.warn(`[open] no app registered to open ".${ext}" (${path})`);
}

/** Whether a file type has a registered owning app (Filer can gate its UI on this). */
export function canOpen(path: string): boolean {
  const dot = path.lastIndexOf(".");
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
  return ext in OWNER_BY_EXT;
}
