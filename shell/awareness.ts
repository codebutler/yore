// Wires the shell's signals — focus, modal dialogs, idle, network, the
// screensaver, and what is playing — into the `yore.awareness` snapshot that
// proactive helpers (Butler) read. Boot calls installAwareness() once; the
// program-facing API is sdk/system/awareness.ts.

import { on as busOn } from "../sdk/system/bus.ts";
import {
  TOPIC_WINDOWS_CHANGED,
  activeSemanticWindow,
} from "../sdk/system/windows/internal/index.ts";
import { desktopWindowSystem } from "../sdk/system/windows/internal/desktop-window-binding.ts";
import { onAwarenessActivity } from "../sdk/platform/input.ts";
import { networkState } from "../sdk/system/yorenet.ts";
import { activityProp } from "../sdk/system/awareness/internal/activity.ts";
import {
  awarenessProp,
  emptySnapshot,
  reportAwareness,
} from "../sdk/system/awareness/internal/awareness-state.ts";
import type { AwarenessSnapshot } from "../sdk/system/awareness/internal/awareness-model.ts";
import { screensaverActive } from "../sdk/system/screensaver/internal/active.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";

function patch(partial: Partial<AwarenessSnapshot>): void {
  const cur = awarenessProp.get();
  awarenessProp.set({
    ...cur,
    ...partial,
    updatedAt: Date.now(),
  });
}

let installed = false;
let lastActivityTs = Date.now();
let idleTimer: ReturnType<typeof setInterval> | null = null;
const unsubs: Array<() => void> = [];

function noteActivity(): void {
  lastActivityTs = Date.now();
  const cur = awarenessProp.get();
  if (cur.idleMs !== 0) patch({ idleMs: 0 });
}

function refreshFocus(): void {
  const handle = activeSemanticWindow();
  if (!handle) {
    const cur = awarenessProp.get();
    if (cur.focus !== null) patch({ focus: null });
    return;
  }
  const appId = handle.app() || "";
  const key = windowSystem(handle).instanceKey();
  const windowId = key == null ? null : String(key);
  const title = handle.label() || handle.name() || appId || "Window";
  const cur = awarenessProp.get();
  const f = cur.focus;
  if (f && f.appId === appId && f.windowId === windowId && f.title === title) return;
  patch({ focus: { appId, windowId, title } });
}

function refreshModal(): void {
  const open = desktopWindowSystem().modalityState().modalOpen;
  const cur = awarenessProp.get();
  if (cur.modalOpen === open) return;
  patch({ modalOpen: open });
}

function tickIdle(): void {
  const idleMs = Date.now() - lastActivityTs;
  const cur = awarenessProp.get();
  const bucket = Math.floor(idleMs / 1000) * 1000;
  if (cur.idleMs === bucket) return;
  patch({ idleMs: bucket });
}

/**
 * Wire shell signals into `yore.awareness`. Safe to call once from boot
 * (`main.ts`). Idempotent.
 */
export function installAwareness(): () => void {
  if (installed) return uninstallAwareness;
  installed = true;
  try {
    patch({
      activity: activityProp.get(),
      network: networkState.get(),
      screensaver: screensaverActive.get(),
    });
    refreshFocus();
    refreshModal();
    noteActivity();

    unsubs.push(reportAwareness());
    unsubs.push(
      busOn(TOPIC_WINDOWS_CHANGED, () => {
        refreshFocus();
        refreshModal();
      }),
    );
    unsubs.push(
      activityProp.on(
        (next: { music: { title: string } | null; game: { id: string; label: string } | null }) => {
          patch({
            activity: {
              music: next.music ? { title: next.music.title } : null,
              game: next.game ? { id: next.game.id, label: next.game.label } : null,
            },
          });
        },
      ),
    );

    unsubs.push(
      networkState.on((next: unknown) => {
        patch({ network: String(next) });
      }),
    );
    unsubs.push(
      screensaverActive.on((next: unknown) => {
        patch({ screensaver: !!next });
      }),
    );

    // Intentional: do NOT listen to pointermove / visibilitychange.
    // Tip idle means "stopped typing / clicking / scrolling", not "mouse
    // frozen". pointermove was resetting idleMs on every jitter (and while
    // the user watched the proactiveDebug console), so tips never cleared
    // the gate idle check.
    unsubs.push(onAwarenessActivity(noteActivity));

    idleTimer = setInterval(() => {
      tickIdle();
      refreshModal();
    }, 1000);

    return uninstallAwareness;
  } catch (error) {
    try {
      uninstallAwareness();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Awareness startup and rollback failed");
    }
    throw error;
  }
}

export function uninstallAwareness(): void {
  if (!installed) return;
  installed = false;
  const errors: unknown[] = [];
  for (const off of unsubs.splice(0).reverse()) {
    try {
      off();
    } catch (error) {
      errors.push(error);
    }
  }
  if (idleTimer) {
    clearInterval(idleTimer);
    idleTimer = null;
  }
  awarenessProp.set(emptySnapshot());
  if (errors.length) throw new AggregateError(errors, "Awareness cleanup failed");
}
