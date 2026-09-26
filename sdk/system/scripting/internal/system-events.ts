// Public bus topics scripts can subscribe to. Internal `yore.*` topics
// carry JS-only payloads (DOM nodes, mutation-tracked objects) and
// participate in close-flow control paths, so we deliberately do NOT
// expose them directly. Instead we register a small curated set of
// script-public topics (no `yore.` prefix) and install bridges from each
// internal source — bus topics, VFS subscriptions — into them, with
// sanitized JSON-able payloads.
//
// See docs/cross-app-scripting.md §16(3): curated, not auto-exposed.
//
// Adding a new public topic = one entry in PUBLIC_TOPICS + one bridge
// in installScriptingBridges. Apps that declare their own events in
// their manifest (PR C) plug into the same registry via a side-channel
// — not implemented here, but the data shape is forward-compatible.

import { on as busOn, emit as busEmit } from "../../bus.ts";
import { subscribe as vfsSubscribe } from "../../files.ts";
import { TOPIC_WINDOW_CLOSED, TOPIC_BEFORE_MINIMIZE } from "../../windows.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { APPS } from "../../apps/internal/app-catalog.ts";
import { TOPIC_PROCESSES_CHANGED } from "../../apps/internal/app-runtime-events.ts";
import { listOwnedTopics } from "../dictionary.ts";
import { windowAt } from "../../../platform/window.ts";
import { TOPIC_WINDOW_OPENED } from "../../windows/internal/index.ts";
import type { Window } from "../../../gui/toolkit.ts";

// Each entry's `payload` describes the runtime shape scripts see;
// `description` is what Scribe's Dictionary tab will render (PR C).
export const PUBLIC_TOPICS = {
  "window.opened": {
    description: "A yore-window was mounted into the desktop.",
    payload: { app: "string", label: "string" },
  },
  "window.closed": {
    description: "A yore-window finished its close animation and was removed.",
    payload: { app: "string", label: "string" },
  },
  "window.minimized": {
    description: "A yore-window minimised to the taskbar.",
    payload: { app: "string", label: "string" },
  },
  "app.changed": {
    description:
      "The running-app roster changed. Coarse — fires once per launch / quit / window-mount.",
    payload: {},
  },
  "vfs.itemAdded": {
    description: "A file or folder was created at a writable path.",
    payload: { path: "string", id: "string" },
  },
  "vfs.itemChanged": {
    description: "An existing file's body or metadata was rewritten.",
    payload: { path: "string", id: "string" },
  },
  "vfs.itemRemoved": {
    description: "A file or folder was moved to Trash or otherwise removed.",
    payload: { path: "string", id: "string" },
  },
};

// Subscription gate. Returns true for:
//   - Curated public system/app events (PUBLIC_TOPICS keys)
//   - Any non-`yore.`-prefixed topic name (the script-public namespace —
//     scripts use this for script-to-script messaging)
// Returns false for `yore.*` (internal topics with JS-only payloads that
// can wedge the close-flow control path if a script subscriber throws).
export function isPublicTopic(topic: string) {
  if (typeof topic !== "string" || !topic) return false;
  if (Object.prototype.hasOwnProperty.call(PUBLIC_TOPICS, topic)) return true;
  return !topic.startsWith("yore.");
}

// True when scripts are forbidden from emitting on this topic. Per
// decision §16(6): scripts can emit anything NOT owned by an app or
// the system. Owned set = curated PUBLIC_TOPICS ∪ every topic declared
// by an app's `events:` block.
const SYSTEM_OWNED = new Set(Object.keys(PUBLIC_TOPICS));

export function isEmittableByScript(topic: string) {
  if (SYSTEM_OWNED.has(topic)) return false;
  if (listOwnedTopics(APPS).has(topic)) return false;
  return true;
}

// Snapshot a yore-window into the shape scripts see in window.* payloads.
// Bus payloads and MutationObserver nodes may still be raw elements —
// intern via windowAt, then read semantic handle fields.
function snapshotWindow(winRaw: unknown) {
  const win = windowAt(winRaw);
  return {
    app: win?.app() || null,
    label: win?.label() || null,
    group: win?.group() || null,
  };
}

function snapshotSemanticWindow(appWindow: Window) {
  return {
    app: appWindow.app() || null,
    label: appWindow.label() || null,
    group: appWindow.group() || null,
  };
}

// The VFS conversion typed subscribe's callback as the union of every
// existing subscriber; the runtime contract is "called with the change
// event (sometimes absent)". Local structural seam.
const subscribeVfs = vfsSubscribe as unknown as (
  prefix: string,
  fn: (evt: { path?: string; id?: unknown; kind?: string } | null | undefined) => void,
) => () => void;

let installed = false;
const unsubs: Array<() => void> = [];

/**
 * Wire internal sources to script-public topics. Idempotent — calling
 * twice is a no-op. Called once from main.js at boot.
 */
export function installScriptingBridges() {
  if (installed) return;
  installed = true;

  // window.* — wrap the existing cb.window.* topics with sanitized snapshots
  unsubs.push(
    busOn<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) => {
      const appWindow = settlement.window;
      busEmit("window.closed", {
        app: appWindow.app() || null,
        label: appWindow.label() || null,
        group: appWindow.group() || null,
      });
    }),
  );
  unsubs.push(
    busOn(TOPIC_BEFORE_MINIMIZE, (winEl: unknown) => {
      busEmit("window.minimized", snapshotWindow(winEl));
    }),
  );

  unsubs.push(
    busOn<Window>(TOPIC_WINDOW_OPENED, (appWindow) => {
      busEmit("window.opened", snapshotSemanticWindow(appWindow));
    }),
  );

  // app.changed — coarse process-roster tick
  unsubs.push(
    busOn(TOPIC_PROCESSES_CHANGED, () => {
      busEmit("app.changed", {});
    }),
  );

  // vfs.* — bridge the existing path-prefix subscribe API. `kind: 'remove'`
  // distinguishes deletes; otherwise the event is an add or change. Since
  // VFS doesn't carry "is this an add or update" today we fold both into
  // itemChanged for now, with an extra hint: writes against an existing
  // path arrive as `vfs.itemChanged`; the `vfs.itemAdded` fires when a
  // path's first write completes (heuristic: id wasn't seen before).
  const seenIds = new Set<unknown>();
  unsubs.push(
    subscribeVfs("/", (evt) => {
      const { path, id, kind } = evt || {};
      if (kind === "remove") {
        if (id != null) seenIds.delete(id);
        busEmit("vfs.itemRemoved", { path, id: id == null ? null : String(id) });
        return;
      }
      if (id != null && !seenIds.has(id)) {
        seenIds.add(id);
        busEmit("vfs.itemAdded", { path, id: String(id) });
      } else {
        busEmit("vfs.itemChanged", { path, id: id == null ? null : String(id) });
      }
    }),
  );
}

// Test escape hatch — drops every bridge installed so tests can run
// installScriptingBridges in isolation. Not used by app code.
export function _uninstallScriptingBridges() {
  for (const u of unsubs) {
    try {
      u();
    } catch {}
  }
  unsubs.length = 0;
  installed = false;
}
