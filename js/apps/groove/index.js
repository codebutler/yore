// Groove — drum-machine step sequencer. 8 voices × 16 sixteenth-notes,
// scheduled via the standard Chris-Wilson lookahead pattern so timing
// stays sample-accurate even when the main thread stutters: a setInterval
// runs every 25ms, looks 100ms ahead, and queues any step boundaries that
// fall inside that window at exact audioCtx.currentTime values.
//
// Synth keyboard and MIDI in/out are intentionally not in this MVP —
// shipping the drums first so the foundation (transport, scheduler, grid
// UI, voice library) is exercised before layering more on.

import { createMutable, createEffect, onCleanup } from "solid-js";
import {
  defineApp,
  importCss,
  VStack,
  Box,
  Label,
  Icon,
  TextField,
  Toolbar,
  ToolButton,
  FieldLabel,
  useKeyHandler,
} from "pc-ui";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { resolveIconUrl } from "../../lib/pc-ui-recipes/icon.js";

import { on as busOn } from "../../bus.js";
import { TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.js";
import { storage } from "../../app-state.js";
import { VOICES } from "./drums.js";

const styleSheet = importCss(import.meta.url, "./style.css");

const STEP_COUNT = 16;
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_S = 0.1;
const STORAGE_KEY = "cb-groove-state";

function blankPattern() {
  return VOICES.map(() => Array(STEP_COUNT).fill(false));
}

function clampBpm(v) {
  if (!Number.isFinite(v)) return 120;
  return Math.max(40, Math.min(240, Math.round(v)));
}

function loadInitial() {
  const parsed = storage.getJson(STORAGE_KEY);
  if (!parsed) return { pattern: blankPattern(), bpm: 120 };
  const pattern = blankPattern();
  if (Array.isArray(parsed.pattern)) {
    for (let v = 0; v < VOICES.length && v < parsed.pattern.length; v++) {
      const src = parsed.pattern[v];
      if (!Array.isArray(src)) continue;
      for (let s = 0; s < STEP_COUNT && s < src.length; s++) {
        pattern[v][s] = !!src[s];
      }
    }
  }
  return { pattern, bpm: clampBpm(parsed.bpm) || 120 };
}

function Groove() {
  const initial = loadInitial();
  const state = createMutable({
    pattern: initial.pattern,
    bpm: initial.bpm,
    playing: false,
    currentStep: 0,
  });

  /** @type {HTMLDivElement | null} */
  let gridEl = null;
  /** @type {HTMLInputElement | null} */
  let bpmEl = null;
  /** @type {HTMLElement | null} */
  let playIconEl = null;
  /** @type {HTMLElement[][]} */
  let cells = [];
  /** @type {ReturnType<typeof setInterval> | null} */
  let schedTimer = null;
  /** @type {number | null} */
  let uiTimer = null;
  let nextNoteTime = 0;
  // The transport reads .playing / .currentStep without registering
  // them as reactive deps (those are write-only signals fed by the
  // scheduler). Mirror them in plain locals so the audio code never
  // accidentally pulls in a tracking context.
  let playing = false;

  const win = activeWin.current;

  function saveState() {
    storage.setJson(STORAGE_KEY, { pattern: state.pattern, bpm: state.bpm });
  }

  function buildGrid() {
    if (!gridEl) return;
    gridEl.replaceChildren();
    cells = [];
    for (let v = 0; v < VOICES.length; v++) {
      const label = document.createElement("div");
      label.className = "groove-row-label";
      label.textContent = VOICES[v].label;
      gridEl.appendChild(label);

      /** @type {HTMLElement[]} */
      const row = [];
      for (let s = 0; s < STEP_COUNT; s++) {
        const cell = document.createElement("div");
        cell.className = "groove-cell";
        cell.dataset.voice = String(v);
        cell.dataset.step = String(s);
        cell.dataset.beat = s % 4 === 0 ? "1" : "0";
        if (state.pattern[v][s]) cell.classList.add("is-on");
        row.push(cell);
        gridEl.appendChild(cell);
      }
      cells.push(row);
    }
  }

  function toggleStep(v, s) {
    const on = !state.pattern[v][s];
    state.pattern[v][s] = on;
    saveState();
    // Audition the voice when turning it on — instant feedback while the
    // transport isn't running, otherwise rely on the next step trigger.
    if (on && !playing) {
      ensureAudio();
      VOICES[v].play(getAudioCtx(), getMasterGain(), getAudioCtx().currentTime, 1);
    }
  }

  function clearPattern() {
    for (let v = 0; v < VOICES.length; v++) {
      for (let s = 0; s < STEP_COUNT; s++) state.pattern[v][s] = false;
    }
    saveState();
  }

  // ── Transport / scheduler ──────────────────────────────────────────

  function secondsPerStep() {
    return 60 / Math.max(1, state.bpm) / 4;
  }

  function togglePlay() {
    if (playing) stop();
    else start();
  }

  function start() {
    ensureAudio();
    const ctx = getAudioCtx();
    if (ctx.state === "suspended") ctx.resume();
    playing = true;
    state.playing = true;
    state.currentStep = 0;
    nextNoteTime = ctx.currentTime + 0.05;
    schedTimer = setInterval(scheduler, LOOKAHEAD_MS);
    startPlayheadLoop();
  }

  function stop() {
    playing = false;
    state.playing = false;
    if (schedTimer) {
      clearInterval(schedTimer);
      schedTimer = null;
    }
    if (uiTimer) {
      cancelAnimationFrame(uiTimer);
      uiTimer = null;
    }
    // Reset playhead so the static UI reads "1/16".
    state.currentStep = 0;
  }

  function scheduler() {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const horizon = ctx.currentTime + SCHEDULE_AHEAD_S;
    let step = state.currentStep;
    while (nextNoteTime < horizon) {
      scheduleStep(step, nextNoteTime);
      nextNoteTime += secondsPerStep();
      step = (step + 1) % STEP_COUNT;
    }
    state.currentStep = step;
  }

  function scheduleStep(step, when) {
    const dest = getMasterGain();
    const ctx = getAudioCtx();
    for (let v = 0; v < VOICES.length; v++) {
      if (state.pattern[v][step]) VOICES[v].play(ctx, dest, when, 1);
    }
  }

  // The scheduler runs ahead of audible time. To paint the playhead in
  // sync with what the listener actually hears, derive the displayed
  // step from audioCtx.currentTime each animation frame.
  function startPlayheadLoop() {
    const startTime = nextNoteTime - secondsPerStep();
    let lastDisplayed = -1;
    const loop = () => {
      if (!playing) return;
      const ctx = getAudioCtx();
      const elapsed = ctx.currentTime - startTime;
      const stepIdx = Math.max(0, Math.floor(elapsed / secondsPerStep())) % STEP_COUNT;
      if (stepIdx !== lastDisplayed) {
        // Direct DOM update — going through state.currentStep here would
        // race with the scheduler's own writes and cause the playhead to
        // jitter back and forth as both effects fight.
        paintPlayhead(stepIdx);
        lastDisplayed = stepIdx;
      }
      uiTimer = requestAnimationFrame(loop);
    };
    uiTimer = requestAnimationFrame(loop);
  }

  // Imperative class toggle — only touch the two columns that change
  // (previous + current) so we don't repaint 128 cells per step.
  let _prevHeadStep = -1;
  function paintPlayhead(step) {
    if (_prevHeadStep >= 0 && _prevHeadStep !== step) {
      for (let v = 0; v < VOICES.length; v++) {
        cells[v]?.[_prevHeadStep]?.classList.remove("is-current");
      }
    }
    for (let v = 0; v < VOICES.length; v++) {
      cells[v]?.[step]?.classList.add("is-current");
    }
    _prevHeadStep = step;
    readoutTextRef && (readoutTextRef.textContent = `${step + 1}/16`);
  }

  /** @type {HTMLElement | null} */
  let readoutTextRef = null;

  // ── Reactivity: pattern cells & static playhead reset ──────────────

  // Pattern-cell highlight. Touches every cell to register all of
  // state.pattern[*][*] as reactive deps, but only flips classes where
  // the on/off bit actually changed (saves DOM work for the common case
  // of toggling one step).
  createEffect(() => {
    if (!cells.length) return;
    for (let v = 0; v < VOICES.length; v++) {
      for (let s = 0; s < STEP_COUNT; s++) {
        const on = state.pattern[v][s];
        const el = cells[v][s];
        if (!el) continue;
        const has = el.classList.contains("is-on");
        if (on !== has) el.classList.toggle("is-on", on);
      }
    }
  });

  // Static playhead repaint when stopped — paintPlayhead's RAF loop owns
  // it while playing. Reading state.currentStep here registers the dep
  // so the readout updates to "1/16" on stop.
  createEffect(() => {
    const step = state.currentStep;
    if (state.playing) return;
    if (cells.length) {
      for (let v = 0; v < VOICES.length; v++) {
        for (let s = 0; s < STEP_COUNT; s++) cells[v][s]?.classList.remove("is-current");
      }
    }
    if (readoutTextRef) readoutTextRef.textContent = `${step + 1}/16`;
    _prevHeadStep = -1;
  });

  // BPM input: keep DOM .value in sync on programmatic changes. Don't
  // overwrite while focused — that would jump the caret mid-edit.
  createEffect(() => {
    if (!bpmEl) return;
    if (document.activeElement === bpmEl) return;
    bpmEl.value = String(state.bpm);
  });

  // Swap the play button's icon between play and stop on transport
  // state. The Icon widget renders via inline mask-image, so toggle
  // the URL directly rather than the (no-op) px- class.
  createEffect(() => {
    if (!playIconEl) return;
    const url = resolveIconUrl(state.playing ? "pc:stop" : "play");
    playIconEl.style.maskImage = `url(${url})`;
    playIconEl.style.webkitMaskImage = `url(${url})`;
  });

  // ── Lifecycle ──────────────────────────────────────────────────────

  // Stop transport when this window is closing (not just hidden — hide
  // should leave the audio running, matching the original behavior).
  const unsubClose = busOn(TOPIC_BEFORE_CLOSE, (closingWin) => {
    if (closingWin === win) stop();
  });
  const onPageHide = () => stop();
  window.addEventListener("pagehide", onPageHide);

  onCleanup(() => {
    stop();
    unsubClose?.();
    window.removeEventListener("pagehide", onPageHide);
  });

  useKeyHandler((e) => {
    if (e.key === " ") {
      togglePlay();
      return true;
    }
    return false;
  });

  // ── Tree ───────────────────────────────────────────────────────────

  return VStack(
    { className: "groove-body" },
    Toolbar(
      {
        className: "groove-toolbar",
        onAction: (act) => {
          if (act === "play") togglePlay();
          else if (act === "clear") clearPattern();
        },
      },
      ToolButton(
        {
          act: "play",
          title: "Play/Stop",
          className: () => `groove-play${state.playing ? " is-playing" : ""}`,
        },
        Icon({
          name: "play",
          size: 11,
          className: "groove-play-icon",
          ref: (el) => {
            playIconEl = /** @type {any} */ (el);
          },
        }),
      ),
      FieldLabel(
        { className: "groove-bpm", title: "Beats per minute" },
        Label({ text: "BPM" }),
        TextField({
          type: "number",
          min: 40,
          max: 240,
          step: 1,
          ariaLabel: "BPM",
          ref: (el) => {
            bpmEl = el;
            el.value = String(state.bpm);
          },
          onInput: (v) => {
            state.bpm = clampBpm(Number(v));
            saveState();
          },
          onChange: () => {
            // Snap displayed value to the clamped state on commit (blur/Enter).
            if (bpmEl) bpmEl.value = String(state.bpm);
          },
        }),
      ),
      ToolButton({ act: "clear", title: "Clear all steps" }, "CLEAR"),
      Box({ className: "spacer" }),
      Box({
        className: "groove-step-readout",
        "aria-live": "off",
        ref: (el) => {
          readoutTextRef = el;
          el.textContent = `${state.currentStep + 1}/16`;
        },
      }),
    ),
    Box({
      className: "groove-grid",
      role: "grid",
      "aria-label": "Step grid",
      ref: (el) => {
        gridEl = el;
        buildGrid();
      },
      onMouseDown: (e) => {
        if (e.button !== 0) return;
        const cell = /** @type {HTMLElement | null} */ (
          /** @type {HTMLElement} */ (e.target).closest(".groove-cell")
        );
        if (!cell) return;
        const v = Number(cell.dataset.voice);
        const s = Number(cell.dataset.step);
        if (Number.isFinite(v) && Number.isFinite(s)) {
          toggleStep(v, s);
          e.preventDefault();
        }
      },
    }),
  );
}

export const { create } = defineApp({
  id: "groove",
  title: "Groove",
  styles: [styleSheet],
  component: Groove,
});
