// Taskbar clock. Real local HH:MM AM/PM + Mon DD YYYY, with the year
// supplied by js/time.js (pinned to 2003 for the early-2000s retro vibe).
//
// Tick once per second; pause when the tab is hidden to avoid burning
// background CPU. Resume immediately on visibility return. Clicking
// the clock toggles the Clock app (open if hidden, hide if visible).

import { now } from "../time.ts";
import { toggleAppVisibility } from "../app-registry.ts";
import { isMobile } from "../mobile.ts";
import { computed, signal } from "../../sdk/gui/reactive.ts";
import { RBox as Box } from "../../sdk/gui/widgets/box.ts";
import { RSpan as Span } from "../../sdk/gui/widgets/span.ts";
import { rAccent, rForeground } from "../../sdk/gui/widgets/widget.ts";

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
  const narrowQuery = matchMedia("(max-width: 640px)");
  const narrowViewport = signal(narrowQuery.matches);
  const updateNarrowViewport = (event: MediaQueryListEvent) => narrowViewport.set(event.matches);
  narrowQuery.addEventListener("change", updateNarrowViewport);
  const time = new Span()
    .nowrap()
    .weight(500)
    .when(mobile, (time) => time.size(16));
  const date = new Span()
    .nowrap()
    .color(rForeground(0.55))
    .bindVisible(computed(() => mobile || !narrowViewport.get()))
    .when(mobile, (date) => date.size(11));
  const clock = new Box()
    .inlineFlex()
    .flexNone()
    .items("center")
    .gap(8)
    .padX(10)
    .borderLeft(rAccent(0.35))
    .color(rForeground(0.85))
    .nowrap()
    .when(mobile, (clock) => clock.lineHeight(1.05))
    .cursor("pointer")
    .semantics({ role: "button", focusable: true, tabIndex: 0 })
    .ariaLabel("Clock")
    .tooltip("Clock")
    .child(time)
    .child(date)
    .onClick(() => toggleAppVisibility("clock"))
    .onKeyEvent((event) => {
      if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
      toggleAppVisibility("clock");
      return { type: "consume" };
    });
  clock.own(() => narrowQuery.removeEventListener("change", updateNarrowViewport));

  let timer: ReturnType<typeof setInterval> | null = null;
  const tick = () => {
    const d = now();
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
  const onVisibilityChange = () => {
    if (document.hidden) stop();
    else start();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  clock.own(() => {
    stop();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });
  start();
  return clock;
}
