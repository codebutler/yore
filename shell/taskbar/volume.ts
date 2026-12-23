import type { UiEnvironment } from "../../sdk/gui/environment.ts";
import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Volume control tray icon. Registered at boot alongside the clock so
// the tray strip has a permanent system entry. Click → small vertical
// slider flyout above the icon; right-click → a menu. State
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
import { systemSoundHost } from "../../sdk/platform/system-sound.ts";
import { openApp } from "../../sdk/system/apps.ts";
import { plainName } from "../../sdk/std/plain-name.ts";
import { notify } from "../../sdk/system/notify.ts";

import { getEdge } from "./edge.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { desktopWorkArea } from "../../sdk/platform/desktop-area.ts";
import {
  Menu,
  Box,
  Button,
  Icon,
  Surface,
  Text,
  accentColor,
  foregroundColor,
  percent,
  px,
  transparentColor,
  windowColor,
  prefersReducedMotion,
  Style,
} from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import { primaryScreen } from "../../sdk/platform/screens.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { closeOtherTaskbarOverlays, registerTaskbarOverlay } from "./overlay-coordinator.ts";

function openContextMenu(x: number, y: number, menu: Menu, environment: UiEnvironment) {
  return import("../../sdk/gui/menu.ts").then((m) => {
    if (environment.disposed) return;
    return m.openContextMenu(x, y, menu, environment);
  });
}

let flyout: Surface | null = null;
let flyoutCleanups: Dispose[] = [];

function clearFlyoutCleanups() {
  for (const dispose of flyoutCleanups.splice(0)) dispose();
}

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

function makeSlider(touch: boolean) {
  const trackW = touch ? 24 : 12;
  const trackH = touch ? 136 : 120;
  const hitW = touch ? 44 : 12;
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
    .h(touch ? 6 : 4)
    .background(accentColor(0.95))
    .border(foregroundColor(0.6))
    .boxContent()
    .noPointer()
    .translate(0, percent(50));
  const track = new Box()
    .relative()
    .w(trackW)
    .h(trackH)
    .background(accentColor(0.06))
    .border(accentColor(0.55))
    .noPointer()
    .children([fill, thumb]);
  const hitArea = new Box()
    .relative()
    .flexRow()
    .items("center")
    .justify("center")
    .w(hitW)
    .h(trackH)
    .cursor("pointer")
    .ownsTouch()
    .child(track);

  function paint() {
    const muted = isMuted();
    const pct = muted ? 0 : Math.round(getMasterVolume() * 100);
    fill.h(`${String(pct)}%`);
    thumb.bottom(`${String(pct)}%`);
  }
  paint();

  function setFromY(clientY: number) {
    const r = track.rect();
    if (r.height <= 0) return;
    const fromBottom = r.bottom - clientY;
    const v = Math.max(0, Math.min(1, fromBottom / r.height));
    setMasterVolume(v);
    // Coming off mute when the user drags the slider up — feels intuitive.
    if (isMuted() && v > 0) setMuted(false);
    paint();
  }

  let dragging = false;
  hitArea.onPointer((e) => {
    if (e.phase === "down") {
      if (e.button !== 0) return;
      hitArea.capturePointer(e.pointerId);
      dragging = true;
      setFromY(e.clientY);
      return { type: "prevent-default" };
    }
    if (e.phase === "move") {
      if (dragging) setFromY(e.clientY);
    } else if (e.phase === "up" || e.phase === "cancel") dragging = false;
    return undefined;
  });

  return { slider: hitArea, paint };
}

function makeMuteButton(touch: boolean) {
  const icon = new Icon(isMuted() ? "px-volume-x" : "px-volume-2").w(16).h(16);
  const label = new Text(isMuted() ? "Unmute" : "Mute")
    .style("inline")
    .size(touch ? 13 : 12)
    .nowrap();
  const button = new Button()
    .type("button")
    .flexRow()
    .items("center")
    .justify("center")
    .gap(4)
    .minW(touch ? 44 : 0)
    .minH(touch ? 44 : 24)
    .padX(touch ? 10 : 6)
    .padY(touch ? 6 : 2)
    .foreground(foregroundColor(0.9))
    .border(accentColor(0.45))
    .background(accentColor(0.06))
    .hover(new Style().background(accentColor(0.14)))
    .active(new Style().background(accentColor(0.22)))
    .cursor("pointer")
    .ariaLabel(isMuted() ? "Unmute" : "Mute")
    .children([icon, label])
    .onClick((event) => {
      event.consume();
      setMuted(!isMuted());
    });
  const sync = () => {
    const muted = isMuted();
    icon.spec(muted ? "px-volume-x" : "px-volume-2");
    label.text(muted ? "Unmute" : "Mute");
    button.ariaLabel(muted ? "Unmute" : "Mute");
    button.background(muted ? accentColor(0.22) : accentColor(0.06));
  };
  sync();
  return { button, sync };
}

function openFlyout(
  anchor: Pick<
    TrayClickSample,
    "left" | "right" | "top" | "bottom" | "width" | "height" | "source"
  >,
) {
  const environment = desktopEnvironment();
  closeOtherTaskbarOverlays(environment, "volume");
  closeFlyout({ instant: true });
  const mobile = isMobile();
  const edge = getEdge();
  const { slider, paint } = makeSlider(mobile);
  const mute = makeMuteButton(mobile);
  const body = new Box()
    .flexCol()
    .items("center")
    .gap(mobile ? 10 : 8)
    .children([slider, mute.button]);

  const widget = widgetKernel(
    widgetKernel(
      new Surface({ shadow: false })
        .controlId("yore-volume-flyout")
        .fixed()
        .z(Z_LAYERS.taskbar)
        .padY(10)
        .padX(mobile ? 12 : 10)
        .background(windowColor())
        .border(accentColor(0.6))
        .shadow(accentColor(0.2), 2, 2, 0)
        .repeatingLinearGradient(0, [
          { color: transparentColor(), position: px(0) },
          { color: transparentColor(), position: px(1) },
          { color: accentColor(0.03), position: px(1) },
          { color: accentColor(0.03), position: px(2) },
        ])
        .transformOrigin("center", edge === "top" || mobile ? "top" : "bottom"),
    ).interactions({ outsidePress: true }),
  )
    .onOutsidePressEvent((event) => {
      if (event.targetWidgets.includes(anchor.source)) return;
      closeFlyout();
    })
    .child(body)
    .open(environment);
  flyout = widget;
  flyoutCleanups = [
    registerTaskbarOverlay(environment, "volume", () => {
      closeFlyout();
    }),
    audioProp.on(() => {
      paint();
      mute.sync();
    }),
    environment.services.keyboard.push("volume-flyout", (event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      closeFlyout();
      return true;
    }),
    environment.services.geometry.subscribe(() => {
      closeFlyout({ instant: true });
    }),
  ];

  // Position centered above the tray icon before the entry transform begins.
  const a = anchor;
  const { width: fw, height: fh } = widget.rect();
  const screen = primaryScreen();
  const clampX = (v: number) =>
    Math.max(screen.left + 8, Math.min(screen.left + screen.width - fw - 8, v));
  const clampY = (v: number) =>
    Math.max(screen.top + 8, Math.min(screen.top + screen.height - fh - 8, v));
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
  } else if (edge === "top" || mobile) {
    left = clampX(a.left + a.width / 2 - fw / 2);
    const barBottom = mobile ? desktopWorkArea()?.top : undefined;
    top = clampY((barBottom ?? a.bottom) + 6);
  } else {
    left = clampX(a.left + a.width / 2 - fw / 2);
    top = Math.max(screen.top + 8, a.top - fh - 6);
  }
  widget.left(left).top(top);
  if (prefersReducedMotion(environment)) {
    widget.scale(1).opacity(1);
  } else {
    widget.motion(["opacity", "transform"], 140, "ease-out").scale(0.5).opacity(0).flush();
    widget.measure();
    widget.scale(1).opacity(1);
  }
}

function closeFlyout(opts: { instant?: boolean } = {}) {
  clearFlyoutCleanups();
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

/** Mute and, where the computer's own sound is Yore's to set (Linux), what it
 *  plays through and the way to the rest. */
function volumeMenu(): Menu {
  const menu = new Menu().add(
    new Menu(isMuted() ? "Unmute" : "Mute").onClick(() => {
      setMuted(!isMuted());
    }),
  );
  const sound = systemSoundHost();
  if (!sound) return menu;
  const outputs = sound.devices()?.outputs ?? [];
  menu.add(new Menu().separator());
  if (outputs.length > 1) {
    for (const { id, label, chosen } of outputs)
      menu.add(
        new Menu(plainName(label))
          .indicator("radio")
          .checked(chosen)
          .onClick(() => {
            sound.chooseOutput(id).catch((error: unknown) => {
              notify(error instanceof Error ? error.message : String(error), { title: "Sound" });
            });
          }),
      );
    menu.add(new Menu().separator());
  }
  return menu.add(new Menu("Sound Settings…").onClick(() => void openApp("settings-sound")));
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
    environment.retirement.own(openContextMenu(e.x, e.y, volumeMenu(), environment));
  });
  // The outputs are known while something hears them.
  const offDevices = systemSoundHost()?.subscribeDevices(() => {});
  const offAudio = audioProp.on(refreshIcon);
  return () => {
    offAudio();
    offDevices?.();
    closeFlyout({ instant: true });
  };
}
