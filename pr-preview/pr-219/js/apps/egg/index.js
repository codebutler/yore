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

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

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
      // Tray-resident pet: × hides so it keeps living in the tray (issue #90).
      onClose: hide,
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
