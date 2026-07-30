// Volume control tray icon. Registered at boot alongside the clock so
// the tray strip has a permanent system entry. Click → small vertical
// slider flyout above the icon; right-click → Mute / Unmute. State
// lives in js/audio.js (already persisted to localStorage).
//
// The slider is a custom widget instead of <input type="range"> so it
// can pick up the CRT chrome cleanly — accent track, accent fill from
// the bottom, a small thumb on the current value line.

import { add as addTray, update as updateTray } from "./tray.ts";
import { getMasterVolume, setMasterVolume, isMuted, setMuted, audioProp } from "../audio.ts";

import { getEdge } from "./edge.ts";
import type { MenuItem } from "../../sdk/gui/menu.ts";

// Dynamic import: this module is statically imported by main.js (via
// js/taskbar/index.js — part of the pre-swControlled boot graph), so a
// static import of the .ts engine would break the first uncontrolled page
// load — see main.js's `swControlled` comment.
function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

let flyoutEl: HTMLDivElement | null = null;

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
  const track = document.createElement("div");
  track.className = "yore-volume-track";
  const fill = document.createElement("div");
  fill.className = "yore-volume-fill";
  const thumb = document.createElement("div");
  thumb.className = "yore-volume-thumb";
  track.appendChild(fill);
  track.appendChild(thumb);

  function paint() {
    const pct = Math.round(getMasterVolume() * 100);
    track.style.setProperty("--volume", pct + "%");
  }
  paint();

  function setFromY(clientY: number) {
    const r = track.getBoundingClientRect();
    const fromBottom = r.bottom - clientY;
    const v = Math.max(0, Math.min(1, fromBottom / r.height));
    setMasterVolume(v);
    // Coming off mute when the user drags the slider up — feels intuitive.
    if (isMuted() && v > 0) setMuted(false);
    paint();
  }

  // pointerdown on the track captures; subsequent move/up come back to
  // it via setPointerCapture so the drag survives leaving the bar.
  track.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    setFromY(e.clientY);
    const onMove = (ev: PointerEvent) => setFromY(ev.clientY);
    const onUp = () => {
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("pointerup", onUp);
      track.removeEventListener("pointercancel", onUp);
    };
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
    track.addEventListener("pointercancel", onUp);
  });

  return track;
}

function openFlyout(anchorEl: Element) {
  closeFlyout({ instant: true });
  flyoutEl = document.createElement("div");
  flyoutEl.className = "yore-popup yore-volume-flyout";
  flyoutEl.appendChild(makeSlider());
  document.body.appendChild(flyoutEl);

  // Position centered above the tray icon. Use offsetWidth/Height (the
  // layout-box size) instead of getBoundingClientRect — the flyout's
  // initial transform: scale(0.5) would distort a getBoundingClientRect
  // measurement and the centering math would be off by half its width.
  const a = anchorEl.getBoundingClientRect();
  const fw = flyoutEl.offsetWidth;
  const fh = flyoutEl.offsetHeight;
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
  flyoutEl.style.left = left + "px";
  flyoutEl.style.top = top + "px";

  // Trigger the open animation on the next frame so the transition runs
  // from the pre-mount transform/opacity state.
  requestAnimationFrame(() => flyoutEl?.classList.add("open"));

  // Outside-click closes (deferred so the same pointerdown that opened
  // the flyout doesn't immediately dismiss it).
  setTimeout(() => {
    document.addEventListener("pointerdown", onOutside, true);
  }, 0);
}

function closeFlyout(opts: { instant?: boolean } = {}) {
  document.removeEventListener("pointerdown", onOutside, true);
  if (!flyoutEl) return;
  const el = flyoutEl;
  flyoutEl = null;
  if (opts.instant) {
    el.remove();
    return;
  }
  el.classList.remove("open");
  el.classList.add("closing");
  setTimeout(() => el.remove(), 160);
}

function onOutside(e: PointerEvent) {
  if (!flyoutEl) return;
  const t = e.target instanceof Element ? e.target : null;
  if (t && flyoutEl.contains(t)) return;
  // A click on the tray icon itself toggles via the onClick handler;
  // skip the outside-click close so we don't immediately re-close.
  if (t?.closest('yore-tray-icon[data-id="volume"]')) return;
  closeFlyout();
}

export function initVolume() {
  addTray({
    id: "volume",
    label: "Volume",
    icon: iconClass(),
    onClick: (e: MouseEvent) => {
      const icon = e.currentTarget;
      if (flyoutEl) closeFlyout();
      else if (icon instanceof Element) openFlyout(icon);
    },
    onContextMenu: (e: MouseEvent) => {
      closeFlyout();
      openContextMenu(e.clientX, e.clientY, [
        { label: isMuted() ? "Unmute" : "Mute", action: () => setMuted(!isMuted()) },
      ]);
    },
  });
  audioProp.on(refreshIcon);
}
