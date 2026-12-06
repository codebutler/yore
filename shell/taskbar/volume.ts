import type { UiEnvironment } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Volume control tray icon. Registered at boot alongside the clock so
// the tray strip has a permanent system entry. Click → small vertical
// slider flyout above the icon; right-click → Mute / Unmute. State
// lives in sdk/system/audio.ts (already persisted to localStorage).
//
// The slider is a custom widget instead of <input type="range"> so it
// can pick up the CRT chrome cleanly — accent track, accent fill from
// the bottom, a small thumb on the current value line.

import {
  add as addTray,
  update as updateTray,
  onClick as onTrayClick,
  onContextMenu as onTrayContextMenu,
} from "../../sdk/system/tray.ts";
import type { TrayClickSample } from "../../sdk/system/tray.ts";
import { getMasterVolume, setMasterVolume, isMuted, setMuted } from "../../sdk/system/audio.ts";
import { audioProp } from "../../sdk/system/audio/internal/volume.ts";

import { getEdge } from "./edge.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { desktopWorkArea } from "../../sdk/platform/desktop-area.ts";
import {
  Menu,
  Box,
  Surface,
  accentColor,
  foregroundColor,
  percent,
  px,
  transparentColor,
  windowColor,
  prefersReducedMotion,
} from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import { viewport } from "../../sdk/platform/viewport.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

function openContextMenu(x: number, y: number, menu: Menu, environment: UiEnvironment) {
  return import("../../sdk/gui/menu.ts").then((m) => {
    if (environment.disposed) return;
    return m.openContextMenu(x, y, menu, environment);
  });
}

let flyout: Surface | null = null;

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
  const fill = new Box()
    .absolute()
    .left(0)
    .right(0)
    .bottom(0)
    .background(accentColor(0.45))
    .noPointer();
  const thumb = new Box()
    .absolute()
    .left(-3)
    .right(-3)
    .h(4)
    .background(accentColor(0.95))
    .border(foregroundColor(0.6))
    .boxContent()
    .noPointer()
    .translate(0, percent(50));
  const track = new Box()
    .relative()
    .w(12)
    .h(120)
    .background(accentColor(0.06))
    .border(accentColor(0.55))
    .cursor("pointer")
    .ownsTouch()
    .children([fill, thumb]);

  function paint() {
    const pct = Math.round(getMasterVolume() * 100);
    fill.h(`${String(pct)}%`);
    thumb.bottom(`${String(pct)}%`);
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
  track.onPointer((e) => {
    if (e.phase === "down") {
      track.capturePointer(e.pointerId);
      dragging = true;
      setFromY(e.clientY);
      return { type: "prevent-default" };
    }
    if (e.phase === "move") {
      if (dragging) setFromY(e.clientY);
    } else if (e.phase === "up" || e.phase === "cancel") dragging = false;
    return undefined;
  });

  return track;
}

function openFlyout(
  anchor: Pick<
    TrayClickSample,
    "left" | "right" | "top" | "bottom" | "width" | "height" | "source"
  >,
) {
  closeFlyout({ instant: true });
  const edge = getEdge();
  const widget = widgetKernel(
    widgetKernel(
      new Surface({ shadow: false })
        .fixed()
        .z(1000)
        .padY(10)
        .padX(14)
        .background(windowColor())
        .border(accentColor(0.6))
        .shadow(accentColor(0.2), 2, 2, 0)
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accentColor(0.03), position: px(1) },
          { color: accentColor(0.03), position: px(2) },
        ])
        .transformOrigin("center", edge === "top" || isMobile() ? "top" : "bottom"),
    ).interactions({ outsidePress: true }),
  )
    .onOutsidePressEvent((event) => {
      if (event.targetWidgets.includes(anchor.source)) return;
      closeFlyout();
    })
    .child(makeSlider())
    .open(desktopEnvironment());
  flyout = widget;

  // Position centered above the tray icon before the entry transform begins.
  const a = anchor;
  const { width: fw, height: fh } = widget.rect();
  const { width: viewportWidth, height: viewportHeight } = viewport();
  const clampX = (v: number) => Math.max(8, Math.min(viewportWidth - fw - 8, v));
  const clampY = (v: number) => Math.max(8, Math.min(viewportHeight - fh - 8, v));
  // Pop the flyout away from the taskbar's docked edge so it never
  // overlaps the bar: above for a bottom bar, below for a top bar, and
  // to the side for a vertical bar. On mobile the tray popup closes when an
  // icon is tapped, so hang the flyout directly below the top bar instead of
  // leaving a gap where the popup used to be.
  let left, top;
  if (edge === "left") {
    left = a.right + 6;
    top = clampY(a.top + a.height / 2 - fh / 2);
  } else if (edge === "right") {
    left = a.left - fw - 6;
    top = clampY(a.top + a.height / 2 - fh / 2);
  } else if (edge === "top" || isMobile()) {
    left = clampX(a.left + a.width / 2 - fw / 2);
    const barBottom = isMobile() ? desktopWorkArea()?.top : undefined;
    top = clampY((barBottom ?? a.bottom) + 6);
  } else {
    left = clampX(a.left + a.width / 2 - fw / 2);
    top = Math.max(8, a.top - fh - 6);
  }
  widget.left(left).top(top);
  if (prefersReducedMotion(desktopEnvironment())) {
    widget.scale(1).opacity(1);
  } else {
    widget.motion(["opacity", "transform"], 140, "ease-out").scale(0.5).opacity(0).flush();
    widget.measure();
    widget.scale(1).opacity(1);
  }
}

function closeFlyout(opts: { instant?: boolean } = {}) {
  if (!flyout) return;
  const current = flyout;
  flyout = null;
  if (opts.instant) {
    current.dispose();
    return;
  }
  if (prefersReducedMotion(desktopEnvironment())) {
    current.close();
    return;
  }
  current.motion(["opacity", "transform"], 140, "ease-in").scale(0.5).opacity(0);
  setTimeout(() => {
    current.close();
  }, 140);
}

export function initVolume(): Dispose {
  addTray({
    id: "volume",
    label: "Volume",
    icon: iconClass(),
  });
  onTrayClick("volume", (e: TrayClickSample) => {
    if (flyout) closeFlyout();
    else openFlyout(e);
  });
  onTrayContextMenu("volume", (e) => {
    const environment = desktopEnvironment();
    closeFlyout();
    environment.retirement.own(
      openContextMenu(
        e.x,
        e.y,
        new Menu().add(
          new Menu(isMuted() ? "Unmute" : "Mute").onClick(() => {
            setMuted(!isMuted());
          }),
        ),
        environment,
      ),
    );
  });
  const offAudio = audioProp.on(refreshIcon);
  return () => {
    offAudio();
    closeFlyout({ instant: true });
  };
}
