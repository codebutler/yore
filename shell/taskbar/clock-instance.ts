// Shared taskbar clock; visibility and time scheduling belong to the host.
import { now } from "../../sdk/std/time.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { timeText } from "../../sdk/system/time-format.ts";
import {
  Box,
  Menu,
  accentColor as accent,
  foregroundColor as fg,
  Text,
} from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import { taskbarButton } from "./keyboard-button.ts";
import type { UiScheduler } from "../../sdk/platform/ui-environment.ts";
export interface ClockDependencies {
  toggleAppVisibility: (id: string) => unknown;
  isMobile: () => boolean;
  isPageHidden: () => boolean;
  onVisibilityChange: (callback: (hidden: boolean) => void) => Dispose;
  isNarrowViewport: () => boolean;
  onNarrowViewportChange: (callback: (matches: boolean) => void) => Dispose;
  scheduler: UiScheduler;
  /** What opens the clock's settings; null on a desktop that has none. */
  settings: () => (() => unknown) | null;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(d: Date) {
  return String(MONTHS[d.getMonth()]) + " " + String(d.getDate()) + " " + String(d.getFullYear());
}

export function createClock({
  toggleAppVisibility,
  isMobile,
  isPageHidden,
  onVisibilityChange,
  isNarrowViewport,
  onNarrowViewportChange,
  scheduler,
  settings,
}: ClockDependencies): Box {
  const mobile = isMobile();
  const narrowViewport = signal(isNarrowViewport());
  const stopNarrowViewport = onNarrowViewportChange((matches) => {
    narrowViewport.set(matches);
  });
  const time = new Text().style("inline").nowrap().weight(500);
  if (mobile) time.size(16);
  const date = new Text()
    .style("inline")
    .nowrap()
    .foreground(fg(0.55))
    .bindVisible(computed(() => mobile || !narrowViewport.get()));
  if (mobile) date.size(11);
  const clock = taskbarButton(
    new Box()
      .inlineFlex()
      .flexNone()
      .items("center")
      .gap(8)
      .padX(10)
      .borderLeft(accent(0.35))
      .foreground(fg(0.85))
      .nowrap()
      .cursor("pointer")
      .ariaLabel("Clock")
      .tooltip("Clock")
      .child(time)
      .child(date)
      .onClick(() => {
        toggleAppVisibility("clock");
      }),
    () => toggleAppVisibility("clock"),
  );
  if (mobile) clock.lineHeight(1.05);
  clock.own(stopNarrowViewport);
  clock.onRightClick((event) => {
    const open = settings();
    // The taskbar's own menu.
    if (!open) return;
    openContextMenu(
      event.x,
      event.y,
      new Menu().add(new Menu("Date & Time Settings…").onClick(() => void open())),
      environmentOf(clock),
    );
    return { type: "consume" };
  });

  let timer: Dispose | null = null;
  const tick = () => {
    const d = new Date(now());
    time.text(timeText(d.getTime()));
    date.text(fmtDate(d));
  };
  const start = () => {
    if (timer) return;
    tick();
    const repeat = () => {
      tick();
      timer = scheduler.delay(1000, repeat);
    };
    timer = scheduler.delay(1000, repeat);
  };
  const stop = () => {
    if (timer) {
      timer();
      timer = null;
    }
  };
  const visibilityChanged = (hidden: boolean) => {
    if (hidden) stop();
    else start();
  };
  const stopVisibility = onVisibilityChange(visibilityChanged);
  clock.own(() => {
    stop();
    stopVisibility();
  });
  if (!isPageHidden()) start();
  return clock;
}
