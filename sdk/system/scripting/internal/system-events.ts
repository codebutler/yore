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
import { watch as vfsWatch, folder } from "../../files.ts";
import { TOPIC_WINDOW_CLOSED, TOPIC_BEFORE_MINIMIZE } from "../../windows.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { APPS } from "../../apps.ts";
import { TOPIC_PROCESSES_CHANGED } from "../../apps/internal/app-runtime-events.ts";
import { listOwnedTopics } from "../dictionary.ts";
import { vfsScriptEvents } from "./vfs-script-events.ts";
import { TOPIC_WINDOW_OPENED } from "../../windows/internal/index.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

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
    description: "A file or folder was moved to the Trash or deleted.",
    payload: { path: "string", id: "string" },
  },
};

// Subscription gate. Returns true for:
//   - Curated public system events (PUBLIC_TOPICS keys)
//   - Events an app declares in its manifest `events:` block, whatever
//     their topic name. Some keep an existing internal name
//     (`yore.tasks.changed`); declaring it is what makes it script API
//     (docs/cross-app-scripting.md §16(3): "Apps add their own via
//     `events:`"), and the bridge sanitizes every payload.
//   - Any non-`yore.`-prefixed topic name (the script-public namespace —
//     scripts use this for script-to-script messaging)
// Returns false for every other `yore.*` topic (internal topics with
// JS-only payloads that can wedge the close-flow control path if a
// script subscriber throws).
export function isPublicTopic(topic: string) {
  if (typeof topic !== "string" || !topic) return false;
  if (Object.prototype.hasOwnProperty.call(PUBLIC_TOPICS, topic)) return true;
  if (!topic.startsWith("yore.")) return true;
  return listOwnedTopics(APPS).has(topic);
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

function snapshotSemanticWindow(appWindow: Window) {
  return {
    app: appWindow.app() || null,
    label: appWindow.label() || null,
    group: windowSystem(appWindow).group() || null,
  };
}

let installed = false;
/** Whether the files are left to `Files.watch`: a whole computer's are too
 *  many to follow for scripts that may never ask. */
let filesUnwatched = false;

/** Whether nothing here tells of `topic`, though it is a public one. */
export const isUntold = (topic: string): boolean => filesUnwatched && topic.startsWith("vfs.");
const unsubs: Array<() => void> = [];

/**
 * Wire internal sources to script-public topics. Idempotent — calling
 * twice is a no-op. Called once at boot; `files: false` where the files are
 * the computer's own.
 */
export function installScriptingBridges(options: { readonly files?: boolean } = {}) {
  if (installed) return;
  installed = true;

  try {
    // window.* — wrap the existing cb.window.* topics with sanitized snapshots
    unsubs.push(
      busOn<WindowClosedSettlement>(TOPIC_WINDOW_CLOSED, (settlement) => {
        const appWindow = settlement.window;
        busEmit("window.closed", {
          app: appWindow.app() || null,
          label: appWindow.label() || null,
          group: windowSystem(appWindow).group() || null,
        });
      }),
    );
    unsubs.push(
      busOn<Window>(TOPIC_BEFORE_MINIMIZE, (appWindow) => {
        busEmit("window.minimized", snapshotSemanticWindow(appWindow));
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

    filesUnwatched = options.files === false;
    if (filesUnwatched) return;

    // vfs.* — bridge the existing path-prefix subscribe API. The mapping
    // (first-seen id → itemAdded, Trash moves → itemRemoved / itemAdded, …)
    // lives in vfs-script-events.ts.
    const seenIds = new Set<unknown>();
    const trash = folder("trash");
    const w = vfsWatch("/", (evt) => {
      for (const { topic, payload } of vfsScriptEvents(evt, seenIds, trash)) {
        busEmit(topic, payload);
      }
    });
    unsubs.push(() => {
      w.cancel();
    });
  } catch (error) {
    _uninstallScriptingBridges();
    throw error;
  }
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
  filesUnwatched = false;
  installed = false;
}
