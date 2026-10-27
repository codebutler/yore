// The debug line of the designer's live preview, apart from the preview so
// the policy around it (apps/wrench/live-preview.ts) can log without loading
// the program host: `localStorage["yore.wrench.previewDebug"]="1"` prints
// `[wrench-preview]` lines.

import { readLocalStorage } from "../../platform/storage.ts";

export function dbg(...parts: unknown[]): void {
  if (readLocalStorage("yore.wrench.previewDebug") === "1")
    console.debug("[wrench-preview]", ...parts);
}
