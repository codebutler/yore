// Shared taskbar clock; visibility and time scheduling belong to the host.
import { now } from "../../sdk/std/time.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { Box, Span, accentColor as accent, foregroundColor as fg } from "../../sdk/gui/toolkit.ts";
import type { Dispose } from "../../sdk/std/signal.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import type { UiScheduler } from "../../sdk/platform/ui-environment.ts";
export interface ClockDependencies {
  toggleAppVisibility: (id: string) => unknown;
  isMobile: () => boolean;
  isPageHidden: () => boolean;
  onVisibilityChange: (callback: (hidden: boolean) => void) => Dispose;
  mediaConditionMatches: (query: string) => boolean;
  onMediaConditionChange: (query: string, callback: (matches: boolean) => void) => Dispose;
  scheduler: UiScheduler;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtTime(d: Date) {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  const mm = m < 10 ? "0" + m : "" + m;
  return h + ":" + mm + " " + ampm;
}

function fmtDate(d: Date) {
  return MONTHS[d.getMonth()] + " " + d.getDate() + " " + d.getFullYear();
}

export function createClock({
  toggleAppVisibility,
  isMobile,
  isPageHidden,
  onVisibilityChange,
  mediaConditionMatches,
  onMediaConditionChange,
  scheduler,
}: ClockDependencies): Box {
  const mobile = isMobile();
  const narrowViewport = signal(mediaConditionMatches("(max-width: 640px)"));
  const stopNarrowViewport = onMediaConditionChange("(max-width: 640px)", (matches) =>
    narrowViewport.set(matches),
  );
  const time = new Span().nowrap().weight(500);
  if (mobile) time.size(16);
  const date = new Span()
    .nowrap()
    .foreground(fg(0.55))
    .bindVisible(computed(() => mobile || !narrowViewport.get()));
  if (mobile) date.size(11);
  const clock = widgetKernel(
    widgetKernel(
      new Box()
        .inlineFlex()
        .flexNone()
        .items("center")
        .gap(8)
        .padX(10)
        .borderLeft(accent(0.35))
        .foreground(fg(0.85))
        .nowrap()
        .cursor("pointer"),
    )
      .semantics({ role: "button", focusable: true, tabIndex: 0 })
      .ariaLabel("Clock")
      .tooltip("Clock")
      .child(time)
      .child(date)
      .onClick(() => {
        toggleAppVisibility("clock");
      }),
  ).onKeyEvent((event) => {
    if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
    toggleAppVisibility("clock");
    return { type: "consume" };
  });
  if (mobile) clock.lineHeight(1.05);
  clock.own(stopNarrowViewport);

  let timer: Dispose | null = null;
  const tick = () => {
    const d = new Date(now());
    time.text(fmtTime(d));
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
