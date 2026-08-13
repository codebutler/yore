// machines-window.ts — the tiny lifecycle residue of Machines. index.ts stays
// DOM-free (no-DOM gate); the pagehide flush so a browser reload persists
// guest disk overlays (and best-effort RAM snapshots) instead of dropping
// in-worker dirties goes through `sdk/platform/dom.ts`'s `onPageHide` — the
// one genuine `window`-global event a DOM-free app needs (same shape as
// `onWindowBlur`), so this file no longer needs its own DOM driver status.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json.

import { onPageHide } from "../../../sdk/platform/dom.ts";

/** Flush running VMs when the page is being unloaded (reload, tab close). */
export function bindPageHide(fn: () => void): () => void {
  return onPageHide(fn);
}
