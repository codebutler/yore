// Archiver — WinRAR-inspired archive opener, ported to the sdk/gui toolkit
// (epic #420 Wave 2). Like Filer (the Wave 2 instanceKey reference), each
// opened archive gets its own window keyed by inode, so this file has no
// `create()` factory: the module itself is the registry's instance (see
// `js/apps/filer/index.ts`'s doc comment for why). All DOM-owning mounting
// lives in dom-host.js; the reactive chrome lives in view.ts; headless state
// lives in store.ts.

import { openArchiver, hide as domHide, isVisible as domIsVisible } from "./dom-host.js";

export function show(path?: string): Promise<unknown> {
  return openArchiver(path);
}
export const hide = domHide;
export const isVisible = domIsVisible;

// File-handler entry point (manifest secondaryOpens + file-opener routing).
export function openFile(entry: { path?: string } | null | undefined): Promise<unknown> {
  return openArchiver(entry?.path);
}
