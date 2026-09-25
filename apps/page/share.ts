// Page's collab surface — coarse whole-document sync. Rich text has no
// fine-grained CRDT here, so the entire serialized editor body is the
// synced value over a single Y.Text (last-writer-wins on truly concurrent
// edits; the common case of people working in different spots round-trips
// fine). Transport is handled by sdk/net/yorelink/internal/yorelink-doc.js.
//
// The binding reads/writes the editor through callbacks the app stamps on
// `entry` (collabRead → sanitized HTML string, collabWrite → re-render the
// editor from an HTML string), so this module never imports the editor's
// sanitizer directly.

import { createYoreLink } from "../../../sdk/net/yorelink/internal/yorelink-doc.ts";
import { applyTextDiff } from "../../../sdk/net/yorelink/internal/text-diff.ts";

// Structural slice of PageEntry (js/apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
interface PageShareEntry {
  collabRead: () => string;
  collabWrite: (html: string) => void;
}

const collab = createYoreLink<PageShareEntry>({
  appId: "yore-page",
  scheme: "page",
  createBinding({ ydoc, entry }) {
    const yText = ydoc.getText("html");
    let lastSnapshot = entry.collabRead();
    let applyingRemote = false;
    const onObserve = () => {
      const next = yText.toString();
      if (entry.collabRead() === next) return; // ignore our own echoes
      applyingRemote = true;
      try {
        entry.collabWrite(next);
      } finally {
        applyingRemote = false;
      }
      lastSnapshot = next;
    };
    return {
      seed() {
        const html = entry.collabRead();
        if (html)
          ydoc.transact(() => {
            yText.insert(0, html);
          }, "local-init");
        lastSnapshot = html;
      },
      push() {
        if (applyingRemote) return;
        const next = entry.collabRead();
        applyTextDiff(yText, lastSnapshot, next);
        lastSnapshot = next;
      },
      observe() {
        yText.observe(onObserve);
      },
      unobserve() {
        try {
          yText.unobserve(onObserve);
        } catch {}
      },
    };
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
