import { storageHost } from "../storage-host.ts";

/** Keep geometry diagnostics available for reports from either renderer. */
export function caretDebug(renderer: string, details: object): void {
  let enabled = false;
  try {
    enabled = storageHost().local.get("yore.editor.caretDebug") === "1";
  } catch {
    // Headless tests have no storage host.
  }
  if (enabled) console.debug("[editor-caret]", renderer, JSON.stringify(details));
}
