// Volume control tray icon. Registered at boot alongside the clock so
// the tray strip has a permanent system entry. Click → small vertical
// slider flyout above the icon; right-click → Mute / Unmute. State
// lives in js/audio.ts (already persisted to localStorage).
//
// The slider is a custom widget instead of <input type="range"> so it
// can pick up the CRT chrome cleanly — accent track, accent fill from
// the bottom, a small thumb on the current value line.

import { add as addTray, update as updateTray } from "./tray.ts";
import { getMasterVolume, setMasterVolume, isMuted, setMuted, audioProp } from "../audio.ts";

import { getEdge } from "./edge.ts";
import type { MenuItem } from "../../sdk/gui/menu.ts";
import { accent, bgWindow, fg } from "../../sdk/gui/toolkit.ts";
import { Box } from "../../sdk/gui/internal/legacy/box.ts";
import { Widget } from "../../sdk/gui/internal/legacy/widget.ts";
import type { Dispose } from "../../sdk/gui/reactive.ts";

function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

class VolumeSurface extends Widget {
  constructor() {
    super("yore-surface");
    this.fixed().z(1000);
  }

  mount(): this {
    document.body.appendChild(this.node);
    return this;
  }
}

let flyout: VolumeSurface | null = null;
let outsideTimer: ReturnType<typeof setTimeout> | null = null;

function iconClass() {
  const v = getMasterVolume();
  if (isMuted() || v <= 0) return "px-volume-x";
  if (v <= 0.33) return "px-volume-1";
  if (v <= 0.66) return "px-volume-2";
  return "px-volume-3";
}

function refreshIcon() {
  updateTray("volume", { icon: iconClass() });
}

function makeSlider() {
  const fill = new Box().absolute().left(0).right(0).bottom(0).bg(accent(0.45)).noPointer();
  const thumb = new Box()
    .absolute()
    .left(-3)
    .right(-3)
    .h(4)
    .bg(accent(0.95))
    .border(fg(0.6))
    .boxContent()
    .noPointer()
    .translate(0, "50%");
  const track = new Box()
    .relative()
    .w(12)
    .h(120)
    .bg(accent(0.06))
    .border(accent(0.55))
    .cursor("pointer")
    .touchAction("none")
    .children([fill, thumb]);

  function paint() {
    const pct = Math.round(getMasterVolume() * 100);
    fill.h(`${pct}%`);
    thumb.bottom(`${pct}%`);
  }
  paint();

  function setFromY(clientY: number) {
    const r = track.rect();
    const fromBottom = r.bottom - clientY;
    const v = Math.max(0, Math.min(1, fromBottom / r.height));
    setMasterVolume(v);
    // Coming off mute when the user drags the slider up — feels intuitive.
    if (isMuted() && v > 0) setMuted(false);
    paint();
  }

  let dragging = false;
  track.onPointerStream({
    capture: true,
    onDown: (e) => {
      e.preventDefault();
      dragging = true;
      setFromY(e.clientY);
    },
    onMove: (e) => {
      if (dragging) setFromY(e.clientY);
    },
    onUp: () => {
      dragging = false;
    },
    onCancel: () => {
      dragging = false;
    },
  });

  return track;
}

function openFlyout(anchorEl: Element) {
  closeFlyout({ instant: true });
  const widget = new VolumeSurface()
    .padY(10)
    .padX(14)
    .bg(bgWindow())
    .border(accent(0.6))
    .shadow(`2px 2px 0 ${accent(0.2)}`)
    .backgroundImage(
      `repeating-linear-gradient(0deg, transparent 0px, transparent 1px, ${accent(0.03)} 1px, ${accent(0.03)} 2px)`,
    )
    .transformOrigin("bottom center")
    .child(makeSlider())
    .mount();
  flyout = widget;

  // Position centered above the tray icon before the entry transform begins.
  const a = anchorEl.getBoundingClientRect();
  const { width: fw, height: fh } = widget.rect();
  const clampX = (v: number) => Math.max(8, Math.min(window.innerWidth - fw - 8, v));
  const clampY = (v: number) => Math.max(8, Math.min(window.innerHeight - fh - 8, v));
  // Pop the flyout away from the taskbar's docked edge so it never
  // overlaps the bar: above for a bottom bar, below for a top bar, and
  // to the side for a vertical bar.
  const edge = getEdge();
  let left, top;
  if (edge === "left") {
    left = a.right + 6;
    top = clampY(a.top + a.height / 2 - fh / 2);
  } else if (edge === "right") {
    left = a.left - fw - 6;
    top = clampY(a.top + a.height / 2 - fh / 2);
  } else if (edge === "top") {
    left = clampX(a.left + a.width / 2 - fw / 2);
    top = a.bottom + 6;
  } else {
    left = clampX(a.left + a.width / 2 - fw / 2);
    top = Math.max(8, a.top - fh - 6);
  }
  widget.left(left).top(top).enter({ transform: "scale(0.5)", opacity: 0 }, 140);

  // Outside-click closes (deferred so the same pointerdown that opened
  // the flyout doesn't immediately dismiss it).
  outsideTimer = setTimeout(() => {
    outsideTimer = null;
    document.addEventListener("pointerdown", onOutside, true);
  }, 0);
}

function closeFlyout(opts: { instant?: boolean } = {}) {
  if (outsideTimer !== null) {
    clearTimeout(outsideTimer);
    outsideTimer = null;
  }
  document.removeEventListener("pointerdown", onOutside, true);
  if (!flyout) return;
  const current = flyout;
  flyout = null;
  if (opts.instant) {
    current.dispose();
    return;
  }
  void current.exit({ transform: "scale(0.5)", opacity: 0 }, 140).then(() => current.dispose());
}

function onOutside(e: PointerEvent) {
  if (!flyout) return;
  const t = e.target instanceof Element ? e.target : null;
  if (t && flyout.attachPlatform((el) => el.contains(t))) return;
  // A click on the tray icon itself toggles via the onClick handler;
  // skip the outside-click close so we don't immediately re-close.
  if (t?.closest('#yore-tray > [data-id="volume"]')) return;
  closeFlyout();
}

export function initVolume(): Dispose {
  addTray({
    id: "volume",
    label: "Volume",
    icon: iconClass(),
    onClick: (e: MouseEvent) => {
      const icon = e.currentTarget;
      if (flyout) closeFlyout();
      else if (icon instanceof Element) openFlyout(icon);
    },
    onContextMenu: (e: MouseEvent) => {
      closeFlyout();
      openContextMenu(e.clientX, e.clientY, [
        { label: isMuted() ? "Unmute" : "Mute", action: () => setMuted(!isMuted()) },
      ]);
    },
  });
  const offAudio = audioProp.on(refreshIcon);
  return () => {
    offAudio();
    closeFlyout({ instant: true });
  };
}
