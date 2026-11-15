// Slide's collab surface — per-card real-time sync. Cards and backgrounds
// sync over Y.Maps keyed by their id, with card order + stack dimensions in
// a small 'meta' map, so concurrent edits to different cards/backgrounds
// merge; same-card edits are last-writer-wins (fine at card granularity).
// The viewed card index (`current`) is deliberately NOT synced — each peer
// navigates the stack independently. Transport: sdk/net/yorelink/internal/yorelink-doc.js;
// keyed diffing: model-diff.js.
//
// Values are deep-cloned crossing the CRDT boundary so the live stack and
// the Y.Maps never share references. The owning window supplies an
// `entry.applyCollab()` callback that re-renders the current card after a
// remote change (it lives in the app closure, next to renderCard).

import { isRecord } from "../../sdk/std/record.ts";
import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import {
  snapshotUnits,
  pushUnits,
  readUnits,
  type ModelUnit,
} from "../../sdk/net/yorelink/internal/model-diff.ts";
import { type Y } from "../../vendor/yjs/yjs.mjs";

function cloneUnits(value: unknown): Record<string, unknown> {
  const cloned: unknown = JSON.parse(JSON.stringify(value));
  if (!isRecord(cloned)) throw new TypeError("Slide collaboration requires a unit map");
  return cloned;
}

function isShareUnitMap(value: unknown): value is Record<string, ShareUnit> {
  return (
    isRecord(value) &&
    Object.values(value).every((unit) => isRecord(unit) && typeof unit.id === "string")
  );
}

function cloneShareUnits(value: unknown): Record<string, ShareUnit> {
  const cloned = cloneUnits(value);
  if (!isShareUnitMap(cloned)) throw new TypeError("Slide collaboration requires units with ids");
  return cloned;
}

// A card/background unit as it round-trips through the Y.Maps: genuinely
// dynamic plain-JSON content (the app's real SlideCard/SlideBackground shape
// — checked at the seams that build/consume the live stack, not here) whose
// only field this module's own bookkeeping (byId/metaOf) relies on is `id`.
interface ShareUnit {
  id: string;
}

const byId = (arr: ShareUnit[]): Record<string, ShareUnit> => {
  const o: Record<string, ShareUnit> = {};
  for (const x of arr) o[x.id] = x;
  return o;
};
const metaOf = (stack: { width: number; height: number; cards: ShareUnit[] }) => ({
  width: stack.width,
  height: stack.height,
  order: stack.cards.map((c) => c.id),
});

// Structural slice of SlideEntry (apps/slide/slide-window.ts) this
// binding needs. `stack`'s card/background lists are kept as the minimal
// `ShareUnit` shape (not the app's real card/background model types) since
// they round-trip through model-diff's plain-JSON `readUnits`/`pushUnits`.
export interface SlideShareEntry {
  stack: {
    cards: ShareUnit[];
    backgrounds: ShareUnit[];
    width: number;
    height: number;
    current: number;
  };
  applyCollab?: () => Promise<void> | void;
  /** Commit an in-progress stroke before remote cards replace the stack. */
  endPaint?: () => void;
  /** Commit in-place text before remote cards replace the stack. */
  endText?: () => void;
}

const collab = createYoreLink<SlideShareEntry>({
  appId: "yore-slide",
  scheme: "slide",
  createBinding({ ydoc, entry, trace }) {
    const yCards = ydoc.getMap<ModelUnit>("cards");
    const yBgs = ydoc.getMap<ModelUnit>("bgs");
    const yMeta = ydoc.getMap<ModelUnit>("meta");
    let cardsSnap = {};
    let bgsSnap = {};
    let metaSnap = {};
    let applyingRemote = false;
    let applyQueued = false;

    function publish() {
      if (applyingRemote) return;
      trace("publish", {
        cards: entry.stack.cards.length,
        backgrounds: entry.stack.backgrounds.length,
      });
      cardsSnap = pushUnits(yCards, cardsSnap, cloneShareUnits(byId(entry.stack.cards)));
      bgsSnap = pushUnits(yBgs, bgsSnap, cloneShareUnits(byId(entry.stack.backgrounds)));
      metaSnap = pushUnits(yMeta, metaSnap, cloneUnits(metaOf(entry.stack)));
    }

    async function applyRemote() {
      trace("apply", { origin: "remote" });
      // Commit the open stroke into Yjs before this turn is marked remote.
      // push() no-ops while applyingRemote is set, and the card replace below
      // would otherwise drop a stroke that never left the local stack.
      entry.endPaint?.();
      applyingRemote = true;
      try {
        // Leave the text editor open until the remote cards are installed.
        // Closing it first commits the draft onto the card that is about to
        // be replaced, so the typing disappears even when that object
        // survived. applyCollab commits it onto the new stack while push()
        // is still suppressed, so the draft cannot land on the incoming
        // transaction.
        const stack = entry.stack;
        const cards = cloneShareUnits(readUnits(yCards)); // { id: card }
        const bgs = cloneShareUnits(readUnits(yBgs)); // { id: bg }
        const meta = readUnits(yMeta) as {
          order?: (string | number)[];
          width?: number;
          height?: number;
        };
        const order = Array.isArray(meta.order) ? meta.order : Object.keys(cards);
        const ordered = order
          .map((id: string | number) => cards[id])
          .filter((card): card is ShareUnit => card !== undefined);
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
      // The snapshot above is the remote cards. This sends only a draft that
      // applyCollab wrote onto an object that still exists.
      publish();
    }

    // Coalesce the three observers firing within one transaction into a
    // single re-render on the microtask tick.
    function queueApply() {
      if (applyQueued) return;
      applyQueued = true;
      Promise.resolve()
        .then(() => {
          applyQueued = false;
          return applyRemote();
        })
        .catch((error: unknown) => {
          console.error("[slide/share] remote update failed:", error);
        });
    }
    const onRemote = (_event: Y.YMapEvent<ModelUnit>, transaction: { origin: string }) => {
      if (transaction.origin === "local") return; // ignore our own writes
      queueApply();
    };

    return {
      seed() {
        cardsSnap = pushUnits(yCards, {}, cloneShareUnits(byId(entry.stack.cards)));
        bgsSnap = pushUnits(yBgs, {}, cloneShareUnits(byId(entry.stack.backgrounds)));
        metaSnap = pushUnits(yMeta, {}, cloneUnits(metaOf(entry.stack)));
      },
      push() {
        publish();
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
