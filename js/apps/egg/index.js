// Egg window: mounts the LCD device, wires the A/B/C buttons +
// keyboard, runs a per-window rAF loop for sprite animation. The sim and
// alerts run independently from the window — they start at eager-mount
// time so the pet keeps decaying / beeping whether or not the window is
// open.
//
// Two paths can show/hide the window:
//   1. Start menu / desktop alias → launchApp → show/hide.
//   2. Task button click → window-actions restore/minimize → toggles
//      the .minimized class directly, no app code called.
//   3. Tray icon click → show() (handler registered below).
// The MutationObserver on cb-window's class attribute covers (2) so the
// render loop starts/stops correctly across all three paths.

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { hasState, newEggState, setState, getState } from "./state.js";
import { ensureSimRunning, runTickNow, stopSim } from "./sim.js";
import { drawLCD, startRenderLoop, stopRenderLoop } from "./render.js";
import { handleButton } from "./menu.js";
import { startAlerts, stopAlerts } from "./alerts.js";
import { add as addTray, remove as removeTray } from "../../taskbar/tray.js";
import { openContextMenu } from "../../context-menu.js";
import { quitApp } from "../../app-registry.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/egg/style.css; the file was deleted in the Phase 2 sweep.
const APP_CSS = `
/* Egg: egg-shaped LCD handheld device, fixed size.
 * The silhouette is two stacked rounded shapes: a wider top with the
 * LCD bezel inset, and a narrower bottom holding the three buttons.
 * Isolated — the shadow root is the scope; rules apply directly. */
  .tama-body {
    padding: 14px 18px 18px;
    display: flex;
    justify-content: center;
  }

  .tama-device {
    --device-w: 220px;
    width: var(--device-w);
    padding: 22px 18px 16px;
    border: 1px solid rgb(var(--c-accent) / 0.5);
    border-radius: 50% / 22%;
    /* Subtle plastic-shell gradient. Stays low-saturation so it sits next to
       the Calculator / Notes window styles without screaming. */
    background:
      radial-gradient(ellipse at 30% 18%, rgb(255 255 255 / 0.5) 0%, transparent 55%),
      linear-gradient(180deg, rgb(var(--c-accent) / 0.12) 0%, rgb(var(--c-accent) / 0.04) 100%);
    background-color: var(--bg-window);
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 0.4),
      inset 0 -2px 0 rgb(0 0 0 / 0.05),
      2px 2px 0 rgb(var(--c-accent) / 0.18);
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
  }

  /* Inset LCD bezel — the dark frame the screen sits in. */
  .tama-screen-bezel {
    width: 168px;
    height: 112px;
    border: 2px solid rgb(var(--c-accent) / 0.65);
    border-radius: 4px;
    background: #6c7860;          /* dim LCD-grey when "off" — drawn over by the glow */
    box-shadow:
      inset 0 2px 4px rgb(0 0 0 / 0.35),
      inset 0 -1px 0 rgb(255 255 255 / 0.08);
    position: relative;
    overflow: hidden;
  }

  /* The greenish "lit LCD" background. Sits behind the canvas so dark pixels
     read as ink on a glowing screen. */
  .tama-screen-glow {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse at 50% 40%, #c8d7a8 0%, #9eb084 75%, #889a72 100%);
  }

  .tama-lcd {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    /* Native canvas is 48x32; CSS scales it ~3.5x. Pixelated keeps the
       pixel-art crisp instead of bilinear-mush. */
    image-rendering: pixelated;
    image-rendering: crisp-edges;
  }

  .tama-buttons {
    display: flex;
    gap: 16px;
    margin-top: 4px;
  }

  .tama-btn {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 1px solid rgb(var(--c-accent) / 0.55);
    background:
      radial-gradient(circle at 35% 30%, rgb(255 255 255 / 0.45) 0%, transparent 55%),
      var(--bg-button);
    color: rgb(var(--c-fg) / 0.85);
    font-family: 'VT323', monospace;
    font-size: 14px;
    cursor: var(--cursor-pointer);
    box-shadow:
      0 1px 0 rgb(255 255 255 / 0.35) inset,
      0 -1px 0 rgb(0 0 0 / 0.08) inset,
      1px 1px 0 rgb(var(--c-accent) / 0.18);
    transition: transform 0.08s ease, box-shadow 0.08s ease;
  }
  .tama-btn:hover { background-color: rgb(var(--c-accent) / 0.1); }
  .tama-btn:active {
    transform: translateY(1px);
    box-shadow:
      0 1px 1px rgb(0 0 0 / 0.15) inset,
      1px 1px 0 rgb(var(--c-accent) / 0.18);
  }

  .tama-brand {
    font-family: 'VT323', monospace;
    font-size: 11px;
    letter-spacing: 0.2em;
    color: rgb(var(--c-fg) / 0.55);
    text-transform: uppercase;
    margin-top: -2px;
  }

  @media (prefers-color-scheme: dark) {
    .tama-screen-bezel {
      border-color: rgb(140 195 255 / 0.6);
    }
    .tama-screen-glow {
      background:
        radial-gradient(ellipse at 50% 40%, #aac28a 0%, #7c9268 75%, #647a52 100%);
    }
  }

/* Tray attention overlay used to live here when Egg was the first
   app to wire up an attention dot. The dot now lives in the Taskbar
   widget's injected chrome CSS (js/lib/pc-ui-dom/widgets/taskbar.js,
   cb-tray-icon[attention] rule); this file no longer owns dock-icon
   styling. */

/* Mobile: the maximized window makes .tama-body fill the viewport, which
   stretches the egg-shaped .tama-device vertically because flexbox cross-
   axis stretch is the default. Pin the device to its content height by
   aligning items at top instead of stretching. */
:host([mobile]) .tama-body {
  align-items: flex-start;
  padding-top: 24px;
}
`;

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

export function create() {
  let win = null;
  let canvas = null;
  let stateObs = null;

  function isVisible() {
    return !!(win && !win.classList.contains("minimized"));
  }

  async function show() {
    await ensureMounted();
    showWindowGroup(win);
    // MutationObserver in wireUp will start the render loop when the
    // .minimized class flips, but the observer hasn't fired yet — call
    // runTickNow here so the state is fresh before the first paint.
    runTickNow();
  }

  function hide() {
    if (win) hideWindowGroup(win);
  }

  async function ensureMounted() {
    win = await mountWindow({
      app: "egg",
      title: "Egg",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      noTaskButton: true, // tray-only — minimize FLIPs to the tray icon
      trayId: "egg",
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/egg/template.html", "tpl-egg"),
      setup: wireUp,
    });
    return win;
  }

  // `mount` keeps the eager-boot contract from app-registry's documented
  // surface, even though egg isn't currently eager. Returns the window.
  async function mount() {
    return ensureMounted();
  }

  function onButton(label) {
    activateWindow(win);
    handleButton(label);
    if (canvas) drawLCD(canvas, getState());
  }

  function onKey(e) {
    if (isTextInput(e)) return false;
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const k = e.key;
    if (k === "a" || k === "A" || k === "ArrowLeft") {
      onButton("A");
      return true;
    }
    if (k === "b" || k === "B" || k === "Enter") {
      onButton("B");
      return true;
    }
    if (k === "c" || k === "C" || k === "Escape" || k === "ArrowRight") {
      onButton("C");
      return true;
    }
    return false;
  }

  function wireUp(mountedWin, root) {
    win = mountedWin;
    canvas = root.querySelector("#tama-lcd");

    root.querySelectorAll(".tama-btn").forEach((/** @type {HTMLElement} */ btn) => {
      btn.addEventListener("click", () => onButton(btn.dataset.btn));
    });
    win.setKeyHandler(onKey);

    // Seed an egg the first time the page is ever loaded. From this point
    // on the pet exists whether or not the user has opened the window.
    if (!hasState()) setState(newEggState(Date.now()));

    // Register a persistent system-tray icon. Click toggles the window —
    // open if hidden/minimized, minimize if currently visible. Mirrors
    // task-button click semantics for an app that has no task button.
    addTray({
      id: "egg",
      label: "Egg",
      icon: "px-egg",
      onClick: async () => {
        const { minimizeWindow, restoreWindow } = await import("../../window-actions.js");
        if (!win) {
          show();
          return;
        }
        const minimized = win.classList.contains("minimized");
        const closed = !!win.dataset.closed;
        const active = win.classList.contains("active");
        if (closed || minimized) {
          if (closed) show();
          else restoreWindow(win);
        } else if (active) {
          minimizeWindow(win);
        } else {
          show();
        }
      },
      onContextMenu: (e) =>
        openContextMenu(e.clientX, e.clientY, [{ label: "Quit", action: () => quitApp("egg") }]),
    });

    // Bring the simulation + alerts online immediately. They run in the
    // background regardless of window visibility — the LCD just visualizes
    // what's already happening.
    ensureSimRunning();
    startAlerts();
    runTickNow();

    // Start/stop the rAF render loop based on window visibility. Both the
    // dock-icon restore path and the menu-driven show path mutate the
    // `minimized` class; this observer is the single source of truth that
    // converts those class changes into render-loop state.
    stateObs = new MutationObserver(() => {
      if (isVisible()) startRenderLoop(canvas);
      else stopRenderLoop();
    });
    stateObs.observe(win, { attributes: true, attributeFilter: ["class"] });
    if (isVisible()) startRenderLoop(canvas);
  }

  // Full teardown: stop the sim + alerts, drop the tray icon, disconnect
  // observers, hide the window. Pet state remains in localStorage so a
  // fresh launch picks up where this left off.
  function onQuit() {
    stopRenderLoop();
    stopSim();
    stopAlerts();
    if (stateObs) {
      stateObs.disconnect();
      stateObs = null;
    }
    if (win) hideWindowGroup(win);
    removeTray("egg");
    win = null;
    canvas = null;
  }

  return { show, hide, isVisible, mount, onQuit };
}
