// Cross-window dock panel drag coordinator (DockLayout D6).
//
// Each mounted DockLayout with a drag key registers a DockPeer here, scoped
// per UI environment. During a header/tab drag or a floating tool window drag,
// the layout asks `peerAt` which peer sits in the frontmost window under the
// pointer (ignoring the dragged floating tool window itself). Dropping onto a
// guide of another peer with the same key hands the panel over to it:
//   - when the target does not declare that panel id, the live panel entry
//     (spec, host, tools, reactive scope) transfers without rebuilding;
//   - when the target already declares that panel id (two windows of the same
//     app), the source closes its copy and the target docks its own copy at
//     the dropped target.
//
// `localStorage["yore.dockLayout.dragDebug"]="1"` traces cross-window dock
// drags (`[dock-layout-drag]`).

import { flagLog } from "../../platform/perf-debug.ts";
import { frontmostWindowAt } from "../../platform/window-stack.ts";
import type { Dispose } from "../widget-kernel.ts";
import type { DockHitRects, DockRect, DropTarget } from "./dock-layout-model.ts";
import type { Box } from "./widgets/box.ts";
import type { DockPanelSpec } from "./widgets/dock-layout.ts";
import type { Widget } from "./widgets/widget.ts";
import type { Window } from "./widgets/window.ts";

export const DOCK_LAYOUT_DRAG_DEBUG = "yore.dockLayout.dragDebug";
const dbg = (...values: unknown[]) => {
  flagLog(DOCK_LAYOUT_DRAG_DEBUG, "dock-layout-drag", ...values);
};

/** A live panel in transit between two DockLayouts that share a drag key. */
export interface DockPanelHandoff {
  readonly spec: DockPanelSpec;
  readonly host: Box;
  readonly tools: readonly Widget[] | null;
  readonly built: boolean;
  readonly disposeScope: Dispose | null;
}

/** A live panel release: the caller adopts `handoff` while the source is still
 *  mounted (so DOM state survives the move), then calls `finish()` so the
 *  source drops the panel and tears down any empty frame or float window. */
export interface DockPanelRelease {
  readonly handoff: DockPanelHandoff;
  finish(): void;
}

export interface DockPeer {
  readonly key: string;
  /** The window the layout sits in, or null. */
  window(): Window | null;
  /** Its window's frame id, or null when not in a window. */
  frameId(): string | null;
  /** The layout's own rect, in client pixels. */
  bounds(): DockRect;
  /** Live geometry of the layout, its center well, and its docked groups. */
  measure(): DockHitRects;
  /** Whether this layout already declares `id`. */
  hasPanel(id: string): boolean;
  /** Prepare to transfer a live panel to another peer that does not declare it. */
  prepareRelease(id: string): DockPanelRelease | null;
  /** Close `id` on this layout because another peer that already declares it
   *  accepted the drop. */
  closeForPeer(id: string): void;
  /** Accept panel `id` dropped at `target` from `from`. */
  adoptPanel(id: string, target: DropTarget, from: DockPeer): boolean;
}

export interface DockDragCoordinator {
  register(peer: DockPeer): () => void;
  peers(key: string): readonly DockPeer[];
  /** The peer under (x, y) sharing `key`, inside the frontmost window at that
   *  point (skipping `excludeFrameId` when dragging a floating tool window). */
  peerAt(key: string, x: number, y: number, excludeFrameId?: string): DockPeer | null;
}

function inside(rect: DockRect, x: number, y: number): boolean {
  return (
    x >= rect.left && x < rect.left + rect.width && y >= rect.top && y < rect.top + rect.height
  );
}

function createCoordinator(): DockDragCoordinator {
  const peers = new Set<DockPeer>();

  return {
    register(peer) {
      peers.add(peer);
      dbg("register", peer.key, peer.frameId());
      return () => {
        peers.delete(peer);
        dbg("unregister", peer.key, peer.frameId());
      };
    },
    peers(key) {
      return [...peers].filter((peer) => peer.key === key);
    },
    peerAt(key, x, y, excludeFrameId) {
      const front = frontmostWindowAt(x, y, excludeFrameId);
      if (front === null) return null;
      for (const peer of peers) {
        if (peer.key !== key || peer.frameId() !== front) continue;
        if (inside(peer.bounds(), x, y)) return peer;
      }
      return null;
    },
  };
}

const coordinators = new WeakMap<object, DockDragCoordinator>();
const DEFAULT_OWNER = {};

/** The coordinator for `owner` (a layout's UI environment); layouts outside
 *  any environment share one default. */
export function dockDrag(owner: object | null): DockDragCoordinator {
  const key = owner ?? DEFAULT_OWNER;
  let coordinator = coordinators.get(key);
  if (!coordinator) {
    coordinator = createCoordinator();
    coordinators.set(key, coordinator);
  }
  return coordinator;
}
