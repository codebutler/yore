// Local "what is the user doing" broker for proactive helpers (Butler) and
// any other subscriber that wants a session snapshot. Apps publish into
// awareness-state; this module installs shell listeners (focus / idle /
// network / screensaver) and re-exports the public API.
//
// Document text is intentionally allowed: Butler's model is on-device.

import { on as busOn } from "./bus.ts";
import { TOPIC_WINDOWS_CHANGED, activeWindow } from "./window-manager/index.ts";
import { activityProp } from "./activity.ts";
import { networkState } from "./network/index.ts";
import { screensaverActive } from "./screensaver-runner.ts";
import {
  TOPIC_AWARENESS,
  awarenessProp,
  clearDocumentContext,
  getAwareness,
  minutesUntilEra,
  setCalendarAwareness,
  setDocumentContext,
  setMailUnread,
  setTasksDueToday,
  truncateDocText,
  DOC_TEXT_CAP,
  emptySnapshot,
} from "./awareness-state.ts";
import { minutesUntil as minutesUntilPure } from "./awareness-model.ts";
import type { AwarenessSnapshot } from "./awareness-model.ts";

export {
  TOPIC_AWARENESS,
  awarenessProp,
  clearDocumentContext,
  getAwareness,
  setCalendarAwareness,
  setDocumentContext,
  setMailUnread,
  setTasksDueToday,
  truncateDocText,
  DOC_TEXT_CAP,
  emptySnapshot,
};

export type {
  AwarenessCalendar,
  AwarenessDocument,
  AwarenessFocus,
  AwarenessSnapshot,
} from "./awareness-state.ts";

/** Minutes from the era-pinned clock to `dtStart` (ms). Negative if past. */
export function minutesUntil(dtStart: number, fromMs?: number): number {
  if (fromMs !== undefined) return minutesUntilPure(dtStart, fromMs);
  return minutesUntilEra(dtStart);
}

function patch(partial: Partial<AwarenessSnapshot>): void {
  const cur = awarenessProp.get();
  awarenessProp.set({
    ...cur,
    ...partial,
    updatedAt: Date.now(),
  });
}

// ── install (DOM) ──────────────────────────────────────────────────────────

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
  const w = activeWindow();
  if (!w) {
    const cur = awarenessProp.get();
    if (cur.focus !== null) patch({ focus: null });
    return;
  }
  const appId = w.getAttribute("app") || "";
  const windowId = w.getAttribute("data-window-id") || w.id || null;
  const title = w.getAttribute("label") || w.getAttribute("name") || appId || "Window";
  const cur = awarenessProp.get();
  const f = cur.focus;
  if (f && f.appId === appId && f.windowId === windowId && f.title === title) return;
  patch({ focus: { appId, windowId, title } });
}

function refreshModal(): void {
  // Only the two actual modality markers: `.yore-modal-host` (alertDialog/
  // confirmDialog/customDialog's `modal: true` path, js/dialog.ts) and
  // `.yore-dialog-sheet-dim` (their `sheet: parentWin` path, always inserted
  // alongside `.yore-dialog-sheet` — js/window-manager/dialog-host.ts
  // attachSheet). Bare `.yore-dialog` is NOT a modality signal: progressDialog
  // (js/dialog.ts) uses that same class for a deliberately non-modal floating
  // window ("please wait" with no backdrop, desktop stays interactive) — an
  // earlier version of this selector matched it too and wrongly gated
  // Butler's proactive tips for the whole duration of background work.
  const open = !!(
    document.querySelector(".yore-modal-host") || document.querySelector(".yore-dialog-sheet-dim")
  );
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

  patch({
    activity: activityProp.get(),
    network: String(networkState.get()),
    screensaver: !!screensaverActive.get(),
  });
  refreshFocus();
  refreshModal();
  noteActivity();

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
  document.addEventListener("pointerdown", noteActivity, { passive: true });
  document.addEventListener("keydown", noteActivity, { passive: true });
  document.addEventListener("wheel", noteActivity, { passive: true });
  document.addEventListener("touchstart", noteActivity, { passive: true });

  idleTimer = setInterval(() => {
    tickIdle();
    refreshModal();
  }, 1000);

  return uninstallAwareness;
}

export function uninstallAwareness(): void {
  if (!installed) return;
  installed = false;
  for (const off of unsubs.splice(0)) off();
  if (idleTimer) {
    clearInterval(idleTimer);
    idleTimer = null;
  }
  document.removeEventListener("pointerdown", noteActivity);
  document.removeEventListener("keydown", noteActivity);
  document.removeEventListener("wheel", noteActivity);
  document.removeEventListener("touchstart", noteActivity);
  awarenessProp.set(emptySnapshot());
}
