// Slide's collab surface — per-card real-time sync. Cards and backgrounds
// sync over Y.Maps keyed by their id, with card order + stack dimensions in
// a small 'meta' map, so concurrent edits to different cards/backgrounds
// merge; same-card edits are last-writer-wins (fine at card granularity).
// The viewed card index (`current`) is deliberately NOT synced — each peer
// navigates the stack independently. Transport: js/collab/doc-collab.js;
// keyed diffing: model-diff.js.
//
// Values are deep-cloned crossing the CRDT boundary so the live stack and
// the Y.Maps never share references. The owning window supplies an
// `entry.applyCollab()` callback that re-renders the current card after a
// remote change (it lives in the app closure, next to renderCard).

import { createDocCollab } from "../../collab/doc-collab.ts";
import { snapshotUnits, pushUnits, readUnits } from "../../collab/model-diff.ts";

const cloneJson = (v: { width?: any; height?: any; order?: any }) => JSON.parse(JSON.stringify(v));
const byId = (arr: any) => {
  const o: Record<string, any> = {};
  for (const x of arr) o[x.id] = x;
  return o;
};
const metaOf = (stack: { width: any; height: any; cards: any[] }) => ({
  width: stack.width,
  height: stack.height,
  order: stack.cards.map((c: { id: any }) => c.id),
});

// Structural slice of SlideEntry (js/apps/slide/slide-window.ts) this
// binding needs. `stack`'s card/background lists are kept as `unknown[]`
// (not the app's real card/background model types) since they round-trip
// through model-diff's plain-JSON `readUnits`/`pushUnits`.
interface SlideShareEntry {
  stack: {
    cards: unknown[];
    backgrounds: unknown[];
    width: number;
    height: number;
    current: number;
  };
  applyCollab?: () => Promise<void> | void;
}

const collab = createDocCollab<SlideShareEntry>({
  appId: "cb-slide",
  scheme: "slide",
  createBinding({ ydoc, entry }) {
    const yCards = ydoc.getMap("cards");
    const yBgs = ydoc.getMap("bgs");
    const yMeta = ydoc.getMap("meta");
    let cardsSnap = {};
    let bgsSnap = {};
    let metaSnap = {};
    let applyingRemote = false;
    let applyQueued = false;

    async function applyRemote() {
      applyingRemote = true;
      try {
        const stack = entry.stack;
        const cards = cloneJson(readUnits(yCards as any)); // { id: card }
        const bgs = cloneJson(readUnits(yBgs as any)); // { id: bg }
        const meta = readUnits(yMeta as any) as {
          order?: (string | number)[];
          width?: number;
          height?: number;
        };
        const order = Array.isArray(meta.order) ? meta.order : Object.keys(cards);
        const ordered = order.map((id: string | number) => cards[id]).filter(Boolean);
        stack.cards = ordered.length ? ordered : Object.values(cards);
        let bgList = Object.values(bgs);
        if (!bgList.length) {
          const { newBackground } = await import("./model.ts");
          bgList = [newBackground()];
        }
        stack.backgrounds = bgList;
        // Number.isFinite(x) doesn't narrow `x` from number|undefined for TS —
        // it's already excluded undefined (NaN) at runtime.
        if (Number.isFinite(meta.width)) stack.width = meta.width as number;
        if (Number.isFinite(meta.height)) stack.height = meta.height as number;
        // `current` is per-viewer — keep ours, just clamp into range.
        stack.current = Math.max(0, Math.min(stack.current, stack.cards.length - 1));
        cardsSnap = snapshotUnits(byId(stack.cards));
        bgsSnap = snapshotUnits(byId(stack.backgrounds));
        metaSnap = snapshotUnits(metaOf(stack));
        await entry.applyCollab?.();
      } finally {
        applyingRemote = false;
      }
    }

    // Coalesce the three observers firing within one transaction into a
    // single re-render on the microtask tick.
    function queueApply() {
      if (applyQueued) return;
      applyQueued = true;
      Promise.resolve().then(() => {
        applyQueued = false;
        applyRemote();
      });
    }
    const onRemote = (_event: any, transaction: { origin: string }) => {
      if (transaction?.origin === "local") return; // ignore our own writes
      queueApply();
    };

    return {
      seed() {
        cardsSnap = pushUnits(yCards, {}, cloneJson(byId(entry.stack.cards)));
        bgsSnap = pushUnits(yBgs, {}, cloneJson(byId(entry.stack.backgrounds)));
        metaSnap = pushUnits(yMeta, {}, cloneJson(metaOf(entry.stack)));
      },
      push() {
        if (applyingRemote) return;
        cardsSnap = pushUnits(yCards, cardsSnap, cloneJson(byId(entry.stack.cards)));
        bgsSnap = pushUnits(yBgs, bgsSnap, cloneJson(byId(entry.stack.backgrounds)));
        metaSnap = pushUnits(yMeta, metaSnap, cloneJson(metaOf(entry.stack)));
      },
      observe() {
        yCards.observe(onRemote);
        yBgs.observe(onRemote);
        yMeta.observe(onRemote);
      },
      unobserve() {
        try {
          yCards.unobserve(onRemote);
        } catch {}
        try {
          yBgs.unobserve(onRemote);
        } catch {}
        try {
          yMeta.unobserve(onRemote);
        } catch {}
      },
    };
  },
});

export const { isSharing, startHost, startPeer, stopSharing, stopActive, pushLocal } = collab;
