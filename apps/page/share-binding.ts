import type { Y } from "../../vendor/yjs/yjs.mjs";

// Structural slice of PageEntry (apps/page/driver.ts) this binding
// needs — kept local (not imported) so this module doesn't reach into the
// app's DOM-adjacent types.
export interface PageShareEntry {
  collabRead: () => string;
  collabCheckpoint: () => Promise<string>;
  collabWrite: (html: string) => void;
}

export function createPageBinding(
  ydoc: Y.Doc,
  entry: PageShareEntry,
  applyTextDiff: (text: Y.Text, previous: string, next: string) => void,
) {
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
    async seed() {
      const html = await entry.collabCheckpoint();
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
}
