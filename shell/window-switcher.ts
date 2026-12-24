// The window switcher: hold Option and tap Tab (on a Mac; Alt where Yore is
// the computer's own desktop), or hold ⌘/Ctrl and tap `, and a panel of live window thumbnails comes up in the middle of
// the screen. Each tap steps the highlight through the windows, most
// recently used first; letting go of the held key switches to the highlighted
// one. Shift steps back, Escape lets go without switching, and a press quick
// enough to beat the panel just switches.
//
// The thumbnails are the taskbar previews' live mirrors (task-preview.ts):
// a video or a running guest keeps moving inside its tile, and a minimized
// window is drawn while the panel holds it and goes idle again afterwards.
//
// Keys come through ONE route-aware registration in the TRANSIENT tier, so a
// switcher chord wins over the focused widget's own Tab traversal, and the
// held modifier's key-up — part of a key sequence that began before the
// switcher opened — still reaches it. Menus and dialogs opened later push
// above it.
//
// `localStorage["yore.switcher.debug"]="1"` traces it (`[window-switcher]`).

import { effect, signal } from "../sdk/std/signal.ts";
import { on } from "../sdk/system/bus.ts";
import { storageHost } from "../sdk/platform/storage-host.ts";
import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
import {
  TOPIC_WINDOWS_CHANGED,
  activeWindowPlace,
  recentSemanticWindows,
} from "../sdk/system/windows/internal/index.ts";
import { restoreWindow } from "../sdk/system/windows.ts";
import { windowSystem } from "../sdk/gui/internal/window-system.ts";
import { shortcutPlatform } from "../sdk/gui/shortcuts.ts";
import { mirrorWindowOnCanvas, stopCanvasMirror } from "../sdk/gui/canvas-surface.ts";
import {
  Box,
  Canvas,
  Surface,
  Text,
  accentColor,
  foregroundColor,
  rgbColor,
  windowColor,
} from "../sdk/gui/toolkit.ts";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { KeyInput, KeySequenceRoute } from "../sdk/platform/keyboard.ts";
import { Z_LAYERS } from "../sdk/platform/z-bands.ts";
import { holdOnScreen } from "../sdk/gui/internal/on-screen.ts";
import { isTaskbarLead } from "./taskbar/window-identity.ts";
import {
  firstIndex,
  releasesHold,
  stepIndex,
  switcherTrigger,
  type SwitcherHold,
} from "./window-switcher-model.ts";
import { previewCaptureEnabled } from "../sdk/system/windows/internal/window-preview.ts";
import { itemAt } from "../sdk/std/array.ts";

/** A press released sooner than this switches without showing the panel. */
const SHOW_DELAY = 150;
const THUMB_W = 200;
const THUMB_H = 140;
/** Without a mirror (no renderer support), a plain box of this size. */
const BLANK_W = 160;
const BLANK_H = 100;

function dbg(message: string, data?: object): void {
  try {
    if (storageHost().local.get("yore.switcher.debug") === "1")
      console.debug("[window-switcher]", message, data ? JSON.stringify(data) : "");
  } catch {
    // Storage unavailable: no tracing.
  }
}

function switchable(win: Window): boolean {
  if (win.lifecycle !== "mounted" || !isTaskbarLead(win)) return false;
  const state = windowSystem(win).frameState();
  return !state.closed && !state.offDesktop && !state.pinned && !state.taskButtonHidden;
}

function titleOf(win: Window): string {
  return win.taskLabel() || win.label() || win.name() || "Window";
}

function bringUp(win: Window): void {
  if (win.lifecycle !== "mounted") return;
  if (windowSystem(win).frameState().minimized) restoreWindow(win);
  else win.activate();
}

interface Session {
  readonly hold: SwitcherHold;
  windows: Window[];
  readonly index: ReturnType<typeof signal<number>>;
  showTimer: ReturnType<typeof setTimeout> | undefined;
  surface: Surface | null;
  thumbnails: Canvas[];
  /** The first pointer report over the panel, and whether it has moved since. */
  firstPointer: string | undefined;
  pointerLive: boolean;
}

/** `ownsAltTab`: see `DesktopPresentation`. */
export function initWindowSwitcher(ownsAltTab?: boolean): () => void {
  let session: Session | null = null;

  const teardown = () => {
    const s = session;
    if (!s) return;
    session = null;
    if (s.showTimer !== undefined) clearTimeout(s.showTimer);
    // Release first: a held mirror keeps a minimized window laid out.
    for (const thumb of s.thumbnails) stopCanvasMirror(thumb);
    s.thumbnails = [];
    s.surface?.close();
    s.surface = null;
  };

  const commit = (win?: Window) => {
    const s = session;
    if (!s) return;
    const target = win ?? itemAt(s.windows, s.index.get());
    dbg("commit", { title: target ? titleOf(target) : null, shown: !!s.surface });
    teardown();
    if (target) bringUp(target);
  };

  const cancel = (reason: string) => {
    if (!session) return;
    dbg("cancel", { reason });
    teardown();
  };

  const buildPanel = (s: Session) => {
    const panel = new Box()
      .flexRow()
      .wrap()
      .justify("center")
      .items("end")
      .gap(8)
      .p(12)
      .background(windowColor())
      .border(foregroundColor(0.25))
      .shadow(rgbColor(0, 0, 0, 0.28), 0, 8, 28)
      .pointerEvents("auto")
      .ariaLabel("Switch windows");
    s.thumbnails = [];
    s.windows.forEach((win, i) => {
      // A blank box until the panel is up and the mirrors start.
      const thumb = new Canvas()
        .border(foregroundColor(0.15))
        .background(windowColor())
        .w(BLANK_W)
        .h(BLANK_H);
      s.thumbnails.push(thumb);
      const title = new Text(titleOf(win))
        .style("inline")
        .size(13)
        .lineHeight(1.1)
        .foreground(foregroundColor(0.85))
        .maxW(THUMB_W)
        .clip()
        .ellipsis();
      const tile = new Box()
        .flexCol()
        .items("center")
        .gap(6)
        .p(6)
        .cursor("pointer")
        .ariaLabel(titleOf(win))
        .children([thumb, title])
        .onMouseMove((e) => {
          if (session !== s) return;
          // The panel opens under wherever the pointer rests, and the browser
          // reports that spot once the panel is laid out. Only a pointer that
          // then really moves picks a tile, or a resting mouse would steal
          // the highlight from the keys.
          const at = `${String(i)}:${String(Math.round(e.x))},${String(Math.round(e.y))}`;
          if (!s.pointerLive) {
            s.firstPointer ??= at;
            if (at === s.firstPointer) return;
            s.pointerLive = true;
          }
          s.index.set(i);
        })
        .onClick(() => {
          commit(win);
        });
      tile.own(
        effect(() => {
          const selected = s.index.get() === i;
          tile
            .border(selected ? accentColor(1) : rgbColor(0, 0, 0, 0), 2)
            .background(selected ? accentColor(0.12) : rgbColor(0, 0, 0, 0));
        }),
      );
      panel.child(tile);
    });
    return panel;
  };

  const show = (s: Session) => {
    if (session !== s || s.surface) return;
    const panel = buildPanel(s);
    // A transparent host over the whole desktop centres the panel; presses pass
    // through everywhere but the panel itself.
    const surface = new Surface()
      .fixed()
      .z(Z_LAYERS.dialog)
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .noPointer()
      .child(panel);
    holdOnScreen(surface, activeWindowPlace, (screen) => {
      panel.maxW(Math.max(THUMB_W + 40, screen.width - 80));
    });
    s.surface = surface.open(desktopEnvironment());
    // A mirror needs its canvas mounted, so they start once the panel is up.
    if (previewCaptureEnabled()) {
      s.windows.forEach((win, i) => {
        const thumb = itemAt(s.thumbnails, i);
        // The mirror sizes the canvas to the window's shape; a window that
        // cannot be mirrored keeps the blank box.
        if (thumb) mirrorWindowOnCanvas(thumb, windowSystem(win).frameId(), THUMB_W, THUMB_H);
      });
    }
    s.surface.enter({ opacity: 0 }, 90);
    dbg("show", { windows: s.windows.map(titleOf), index: s.index.get() });
  };

  const start = (hold: SwitcherHold, direction: 1 | -1): boolean => {
    const windows = recentSemanticWindows().filter(switchable);
    const firstWindow = windows[0];
    if (firstWindow === undefined) return false;
    const s: Session = {
      hold,
      windows,
      index: signal(
        firstIndex(direction, windows.length, windowSystem(firstWindow).frameState().active),
      ),
      showTimer: undefined,
      surface: null,
      thumbnails: [],
      firstPointer: undefined,
      pointerLive: false,
    };
    session = s;
    s.showTimer = setTimeout(() => {
      s.showTimer = undefined;
      show(s);
    }, SHOW_DELAY);
    dbg("start", { hold, direction, count: windows.length });
    return true;
  };

  const step = (direction: 1 | -1) => {
    const s = session;
    if (!s) return;
    s.index.set(stepIndex(s.index.get(), direction, s.windows.length));
    // Stepping is deliberate: show the panel now rather than after the delay.
    if (s.showTimer !== undefined) {
      clearTimeout(s.showTimer);
      s.showTimer = undefined;
      show(s);
    }
  };

  const keyDown = (e: KeyInput): boolean => {
    const trigger = switcherTrigger(e, shortcutPlatform(), ownsAltTab);
    const s = session;
    if (!s) {
      if (!trigger || e.composing) return false;
      return start(trigger.hold, trigger.direction);
    }
    // The switcher is up: every key is its own, so Option+letter does not
    // type into the window underneath.
    if (!e[s.hold]) {
      // A key without the hold means its release was missed (focus left
      // the page mid-switch): settle as if it had been let go.
      commit();
      return true;
    }
    if (trigger && trigger.hold === s.hold) step(trigger.direction);
    else if (e.key === "Escape") cancel("escape");
    else if (e.key === "Enter") commit();
    else if (e.key === "ArrowRight") step(1);
    else if (e.key === "ArrowLeft") step(-1);
    return true;
  };

  const route = (): KeySequenceRoute => ({
    deliver: (e) => {
      if (e.kind === "down") return e.repeat && session ? true : keyDown(e);
      if (session && releasesHold(e.key, session.hold)) {
        commit();
        return true;
      }
      return false;
    },
    // The host dropped the key sequence (the page lost focus): a release
    // will never come, so let go without switching.
    cancel: (reason) => {
      if (reason === "host-cancelled" || reason === "keyboard-disposed") cancel(reason);
    },
  });

  const unregister = desktopEnvironment().services.keyboard.pushRoute(
    "window-switcher",
    () => route(),
    { tier: "transient" },
  );

  const offWindows = on(TOPIC_WINDOWS_CHANGED, () => {
    const s = session;
    if (!s) return;
    const remaining = s.windows.filter(switchable);
    if (remaining.length === s.windows.length) return;
    // A window went away mid-switch: drop its tile, keep the highlight on
    // the same window when it survives.
    const current = itemAt(s.windows, s.index.get());
    if (remaining.length === 0) {
      cancel("no windows");
      return;
    }
    s.windows = remaining;
    const kept = current ? remaining.indexOf(current) : -1;
    s.index.set(kept >= 0 ? kept : Math.min(s.index.get(), remaining.length - 1));
    if (s.surface) {
      for (const thumb of s.thumbnails) stopCanvasMirror(thumb);
      s.surface.close();
      s.surface = null;
      show(s);
    }
  });

  return () => {
    teardown();
    unregister();
    offWindows();
  };
}
