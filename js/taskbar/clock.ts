// Taskbar clock. Real local HH:MM AM/PM + Mon DD YYYY, with the year
// supplied by js/time.js (pinned to 2003 for the early-2000s retro vibe).
//
// Tick once per second; pause when the tab is hidden to avoid burning
// background CPU. Resume immediately on visibility return. Clicking
// the clock toggles the Clock app (open if hidden, hide if visible).

import { now } from "../time.ts";
import { toggleAppVisibility } from "../app-registry.ts";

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

export function initClock() {
  const el =
    /** @type {HTMLElement & { setTime?: (s: string) => void, setDate?: (s: string) => void }} */ (
      document.querySelector("cb-clock")
    );
  if (!el) return;
  el.style.cursor = "var(--cursor-pointer)";
  el.addEventListener("click", () => toggleAppVisibility("clock"));
  let timer: number = null;
  const tick = () => {
    const d = now();
    el.setTime?.(fmtTime(d));
    el.setDate?.(fmtDate(d));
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
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
  start();
}
