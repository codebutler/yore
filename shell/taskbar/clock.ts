// Taskbar clock. Real local HH:MM AM/PM + Mon DD YYYY, with the year
// supplied by sdk/std/time.js (pinned to 2003 for the early-2000s retro vibe).
//
// Tick once per second; pause when the tab is hidden to avoid burning
// background CPU. Resume immediately on visibility return. Clicking
// the clock toggles the Clock app (open if hidden, hide if visible).

import { now } from "../../sdk/std/time.ts";
import { toggleAppVisibility } from "../../sdk/system/apps.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { Box, Span, accentColor as accent, foregroundColor as fg } from "../../sdk/gui/toolkit.ts";
import { isPageHidden, onVisibilityChange } from "../../sdk/platform/lifecycle.ts";
import { mediaConditionMatches, onMediaConditionChange } from "../../sdk/platform/preferences.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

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

export function createClock(): Box {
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
      .onClick(() => toggleAppVisibility("clock")),
  ).onKeyEvent((event) => {
    if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
    toggleAppVisibility("clock");
    return { type: "consume" };
  });
  if (mobile) clock.lineHeight(1.05);
  clock.own(stopNarrowViewport);

  let timer: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    const d = new Date(now());
    time.text(fmtTime(d));
    date.text(fmtDate(d));
  };
  const start = () => {
    if (timer) return;
    tick();
    timer = setInterval(tick, 1000);
  };
  const stop = () => {
    if (timer) {
      clearInterval(timer);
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
