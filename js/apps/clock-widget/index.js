// Clock Widget — analog clock that lives in the desktop sticky band
// (no titlebar, no taskbar button) alongside Stickies. Sized small,
// draggable like any cb-window. Right-click on a sticky-style window
// removes it via the standard cb-close path.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { now } from '../../time.js';

export function create() {
  let win = null;
  let canvas = null;
  let tickInterval = null;

  function isVisible() {
    return !!(win && win.isConnected && !win.classList.contains('minimized') && !win.dataset.closed);
  }

  function quit() {
    stopTicking();
    win = canvas = null;
  }

  async function show() {
    await mountWindow({
      app: 'clock-widget',
      title: 'Clock Widget',
      singleton: true,
      // Desktop-widget framing: same flags Stickies uses to drop into
      // the sticky band and stay off the taskbar.
      sticky: true,
      noTaskButton: true,
      noMinimize: true,
      noMaximize: true,
      minimized: true,
      width: 140,
      height: 140,
      body: () => loadTemplate('js/apps/clock-widget/template.html', 'tpl-clock-widget'),
      setup: wireUp,
    });
    showWindowGroup(win);
    startTicking();
  }

  function hide() {
    if (win) hideWindowGroup(win);
    stopTicking();
  }

  function wireUp(mountedWin) {
    win = mountedWin;
    canvas = win.querySelector('.cw-face');
    sizeCanvas();
    // Re-size the canvas backing-store when the window resizes (cb-window
    // honours resize handles even when noMinimize/noMaximize). Without
    // this the analog face stretches/blurs.
    new ResizeObserver(sizeCanvas).observe(canvas);
    // Pause ticking when the widget is hidden — saves a per-second redraw
    // for nothing.
    new MutationObserver(() => {
      if (isVisible()) startTicking();
      else stopTicking();
    }).observe(win, { attributes: true, attributeFilter: ['class', 'data-closed'] });
  }

  function sizeCanvas() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW === 0 || cssH === 0) return;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFace(now());
  }

  function startTicking() {
    if (tickInterval) return;
    drawFace(now());
    tickInterval = setInterval(() => {
      if (!isVisible()) return;
      drawFace(now());
    }, 1000);
  }

  function stopTicking() {
    if (tickInterval) { clearInterval(tickInterval); tickInterval = null; }
  }

  // Analog face — same shape as the windowed Clock app's drawFace, but
  // sized to the widget's smaller canvas.
  function drawFace(d) {
    if (!canvas) return;
    const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    const cx = W / 2;
    const cy = H / 2;
    const r = Math.min(cx, cy) - 3;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    const ink    = isDark ? 'rgba(230,240,255,0.95)' : 'rgba(20,40,90,0.95)';
    const second = isDark ? 'rgba(255,120,120,0.95)' : 'rgba(170,30,30,0.95)';

    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      ctx.lineWidth = i % 3 === 0 ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 5), cy + Math.sin(a) * (r - 5));
      ctx.lineTo(cx + Math.cos(a) * (r - 1), cy + Math.sin(a) * (r - 1));
      ctx.stroke();
    }

    const h = d.getHours() % 12;
    const m = d.getMinutes();
    const s = d.getSeconds();
    const hourA = ((h + m / 60) / 12) * Math.PI * 2 - Math.PI / 2;
    const minA  = ((m + s / 60) / 60) * Math.PI * 2 - Math.PI / 2;
    const secA  = (s / 60) * Math.PI * 2 - Math.PI / 2;

    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(hourA) * (r * 0.5), cy + Math.sin(hourA) * (r * 0.5));
    ctx.stroke();

    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(minA) * (r * 0.78), cy + Math.sin(minA) * (r * 0.78));
    ctx.stroke();

    ctx.strokeStyle = second;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(secA) * (r * 0.85), cy + Math.sin(secA) * (r * 0.85));
    ctx.stroke();

    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  return { show, hide, isVisible, quit };
}
