// Y2K clock. Real local HH:MM AM/PM + Mon DD with the year forced
// to '03 (matching the early-2000s retro vibe).
//
// Tick once per second; pause when the tab is hidden to avoid burning
// background CPU. Resume immediately on visibility return.

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function fmtTime(d) {
  let h = d.getHours();
  const m = d.getMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  const mm = m < 10 ? '0' + m : '' + m;
  return h + ':' + mm + ' ' + ampm;
}

function fmtDate(d) {
  // Real month/day; year hard-coded to 2003 for the Y2K vibe.
  return MONTHS[d.getMonth()] + ' ' + d.getDate() + ' 2003';
}

export function initClock() {
  const el = document.querySelector('cb-clock');
  if (!el) return;
  let timer = null;
  const tick = () => {
    const d = new Date();
    el.setTime?.(fmtTime(d));
    el.setDate?.(fmtDate(d));
  };
  const start = () => {
    if (timer) return;
    tick();
    timer = setInterval(tick, 1000);
  };
  const stop = () => {
    if (timer) { clearInterval(timer); timer = null; }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop(); else start();
  });
  start();
}
