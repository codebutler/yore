// The meeting point of DocumentLayouts that share a drag key: Terminal's
// windows, or one Wrench project's main and editor windows.
//
// Each mounted layout with a key registers a LayoutPeer here. During a tab
// drag the layout asks `peerAt` which peer is under the pointer — the one in
// the frontmost window (sdk/platform/window-stack.ts) whose layout contains
// the point. A drop there is a request to that peer's app to move the tab's
// record; the live pane follows on its own:
//
//   - a tab that leaves a layout is PARKED here for one microtask instead of
//     being disposed, and a layout the same tab arrives in CLAIMS it;
//   - if the arrival is seen first, `claim` asks the layout still holding
//     the tab to RELEASE its pane;
//   - an arrival can carry where it was dropped (`expectArrival`).
//
// So an app moves records and never touches a pane widget, whichever order
// it removes and adds them in. One coordinator per UI environment.

import { flagLog } from "../../platform/perf-debug.ts";
import { frontmostWindowAt } from "../../platform/window-stack.ts";
import type {
  DocDropTarget,
  DocGroupRects,
  DocRect,
  DocumentLayoutValue,
} from "./document-layout-model.ts";
import type { Widget } from "./widgets/widget.ts";
import type { Window } from "./widgets/window.ts";

// Handoffs trace under the drag's flag: `[doc-layout-drag]` park / claim /
// release / timeout lines, so a "the moved tab came up blank" report shows
// where its pane went.
const dbg = (...values: unknown[]) =>
  flagLog("yore.docLayout.dragDebug", "doc-layout-drag", ...values);

/** A tab's live pane in transit: its permanent host, the built content (if
 *  any) and the reactive scope that content was built in. */
export interface PaneHandoff {
  readonly host: Widget;
  readonly content: Widget | null;
  readonly dispose: (() => void) | null;
}

export interface LayoutPeer {
  readonly key: string;
  /** The window the layout sits in, or null. */
  window(): Window | null;
  /** Its window's frame id, or null when it is not in a window. */
  frameId(): string | null;
  measure(): DocGroupRects[];
  /** The layout's own rect, in client pixels. */
  bounds(): DocRect;
  holds(tab: string): boolean;
  /** Give up a live pane without disposing it (it is moving elsewhere). */
  release(tab: string): PaneHandoff | null;
  /** Ask this layout's app to move `tab`'s record here from `from`. */
  adopt(tab: string, from: LayoutPeer): void;
  /** The layout's current arrangement (a persisting layout stores it). */
  arrangement(): DocumentLayoutValue;
}

export interface DocumentDragCoordinator {
  register(peer: LayoutPeer): () => void;
  peers(key: string): readonly LayoutPeer[];
  park(key: string, tab: string, pane: PaneHandoff): void;
  claim(key: string, tab: string, claimant: LayoutPeer): PaneHandoff | null;
  expectArrival(key: string, tab: string, at: LayoutPeer, target: DocDropTarget): void;
  takeArrival(key: string, tab: string, at: LayoutPeer): DocDropTarget | null;
  peerAt(key: string, x: number, y: number): LayoutPeer | null;
  /** A peer's arrangement or window geometry changed. */
  changed(key: string): void;
  onChange(key: string, fn: () => void): () => void;
}

function inside(rect: DocRect, x: number, y: number): boolean {
  return (
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
  );
}

function disposeHandoff(pane: PaneHandoff): void {
  if (pane.content && pane.content.lifecycle !== "disposed") pane.content.dispose();
  pane.dispose?.();
  if (pane.host.lifecycle !== "disposed") pane.host.dispose();
}

function createCoordinator(): DocumentDragCoordinator {
  const peers = new Set<LayoutPeer>();
  const parked = new Map<string, PaneHandoff>();
  const arrivals = new Map<string, { at: LayoutPeer; target: DocDropTarget }>();
  const slot = (key: string, tab: string) => `${key}\u0000${tab}`;
  const listeners = new Map<string, Set<() => void>>();

  return {
    register(peer) {
      peers.add(peer);
      return () => {
        peers.delete(peer);
      };
    },
    peers(key) {
      return [...peers].filter((peer) => peer.key === key);
    },
    park(key, tab, pane) {
      const id = slot(key, tab);
      parked.set(id, pane);
      dbg("park", key, tab);
      void Promise.resolve().then(() => {
        if (parked.get(id) !== pane) return;
        parked.delete(id);
        dbg("timeout", key, tab, "unclaimed — disposed");
        disposeHandoff(pane);
      });
    },
    claim(key, tab, claimant) {
      const id = slot(key, tab);
      const waiting = parked.get(id);
      if (waiting) {
        parked.delete(id);
        dbg("claim", key, tab, "parked");
        return waiting;
      }
      for (const peer of peers) {
        if (peer === claimant || peer.key !== key || !peer.holds(tab)) continue;
        dbg("claim", key, tab, "released by its holder");
        return peer.release(tab);
      }
      return null;
    },
    expectArrival(key, tab, at, target) {
      arrivals.set(slot(key, tab), { at, target });
    },
    takeArrival(key, tab, at) {
      const id = slot(key, tab);
      const arrival = arrivals.get(id);
      if (!arrival || arrival.at !== at) return null;
      arrivals.delete(id);
      return arrival.target;
    },
    changed(key) {
      for (const fn of [...(listeners.get(key) ?? [])]) fn();
    },
    onChange(key, fn) {
      let set = listeners.get(key);
      if (!set) listeners.set(key, (set = new Set()));
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    peerAt(key, x, y) {
      const front = frontmostWindowAt(x, y);
      if (front === null) return null;
      for (const peer of peers) {
        if (peer.key !== key || peer.frameId() !== front) continue;
        if (inside(peer.bounds(), x, y)) return peer;
      }
      return null;
    },
  };
}

const coordinators = new WeakMap<object, DocumentDragCoordinator>();
const DEFAULT_OWNER = {};

/** The coordinator for `owner` (a layout's UI environment); layouts outside
 *  any environment share one default. */
export function documentDrag(owner: object | null): DocumentDragCoordinator {
  const key = owner ?? DEFAULT_OWNER;
  let coordinator = coordinators.get(key);
  if (!coordinator) {
    coordinator = createCoordinator();
    coordinators.set(key, coordinator);
  }
  return coordinator;
}
