// Groove view (sdk/gui toolkit, DOM-free) — drum-machine step sequencer.
// 8 voices × 16 sixteenth-notes, scheduled via the standard Chris-Wilson
// lookahead pattern so timing stays sample-accurate even when the main
// thread stutters: a setInterval runs every 25ms, looks 100ms ahead, and
// queues any step boundaries that fall inside that window at exact
// audioCtx.currentTime values.

import {
  Window,
  Box,
  Label,
  Icon,
  Input,
  Toolbar,
  ToolButton,
  Widget,
  Span,
  FieldLabel,
  signal,
  computed,
  effect,
  accent,
  bgButton,
  bgWindow,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.js";
import { storage } from "../../app-state.js";
import { isMobile } from "../../mobile.js";
import { VOICES } from "./drums.js";

const STEP_COUNT = 16;
const LOOKAHEAD_MS = 25; // scheduler tick interval
const SCHEDULE_AHEAD_S = 0.1; // how far ahead we queue (100ms)
const STORAGE_KEY = "cb-groove-state";
const CELL = 28; // --groove-cell
const LABEL_W = 64; // --groove-label-w
const chrome40 = accent(0.4); // --groove-chrome
const ACCENT = "rgb(var(--c-accent))";

function clampBpm(v: number): number {
  if (!Number.isFinite(v)) return 120;
  return Math.max(40, Math.min(240, Math.round(v)));
}

function blankPattern(): boolean[][] {
  return VOICES.map(() => Array(STEP_COUNT).fill(false));
}

function loadState(): { pattern: boolean[][]; bpm: number } {
  const parsed = storage.getJson(STORAGE_KEY) as {
    pattern?: unknown[][];
    bpm?: number;
  } | null;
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
  return { pattern, bpm: clampBpm(parsed.bpm ?? NaN) || 120 };
}

export interface GrooveView {
  stopTransport(): void;
  dispose(): void;
}

function grooveView(cx: ViewCx): { root: Window; stopTransport(): void } {
  const saved = loadState();
  // Cell on/off state — one signal per cell so a toggle repaints one cell.
  const pattern: Signal<boolean>[][] = saved.pattern.map((row) => row.map((on) => signal(on)));
  let bpm = saved.bpm;
  const playing = signal(false);
  const currentStep = signal(-1); // audible playhead column (-1 = stopped)
  const readout = computed(() =>
    playing.get() && currentStep.get() >= 0 ? `${currentStep.get() + 1}/16` : "1/16",
  );

  function saveState(): void {
    storage.setJson(STORAGE_KEY, {
      pattern: pattern.map((row) => row.map((s) => s.get())),
      bpm,
    });
  }

  // ── Transport / scheduler ──────────────────────────────────────────
  let nextNoteTime = 0;
  let schedStep = 0;
  let schedTimer: ReturnType<typeof setInterval> | null = null;
  let uiTimer: number | null = null;

  function secondsPerStep(): number {
    // 16th-notes: a quarter note is 60/BPM seconds; sixteenth = /4.
    return 60 / Math.max(1, bpm) / 4;
  }

  function scheduleStep(step: number, when: number): void {
    const dest = getMasterGain();
    const ctx = getAudioCtx();
    for (let v = 0; v < VOICES.length; v++) {
      if (pattern[v][step].get()) VOICES[v].play(ctx, dest, when, 1);
    }
  }

  function scheduler(): void {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const horizon = ctx.currentTime + SCHEDULE_AHEAD_S;
    while (nextNoteTime < horizon) {
      scheduleStep(schedStep, nextNoteTime);
      nextNoteTime += secondsPerStep();
      schedStep = (schedStep + 1) % STEP_COUNT;
    }
  }

  // The scheduler runs ahead of audible time. To paint the playhead in sync
  // with what the listener actually hears, derive the displayed step from
  // audioCtx.currentTime each animation frame.
  function startPlayheadLoop(): void {
    const startTime = nextNoteTime - secondsPerStep(); // step 0's audible moment
    const loop = () => {
      if (!playing.get()) return;
      const ctx = getAudioCtx();
      const elapsed = ctx.currentTime - startTime;
      const stepIdx = Math.max(0, Math.floor(elapsed / secondsPerStep())) % STEP_COUNT;
      currentStep.set(stepIdx);
      uiTimer = requestAnimationFrame(loop);
    };
    uiTimer = requestAnimationFrame(loop);
  }

  function start(): void {
    ensureAudio();
    const ctx = getAudioCtx();
    if (ctx.state === "suspended") ctx.resume();
    playing.set(true);
    schedStep = 0;
    nextNoteTime = ctx.currentTime + 0.05;
    schedTimer = setInterval(scheduler, LOOKAHEAD_MS);
    startPlayheadLoop();
  }

  function stop(): void {
    playing.set(false);
    if (schedTimer) {
      clearInterval(schedTimer);
      schedTimer = null;
    }
    if (uiTimer != null) {
      cancelAnimationFrame(uiTimer);
      uiTimer = null;
    }
    currentStep.set(-1);
  }

  function togglePlay(): void {
    if (playing.get()) stop();
    else start();
  }

  function clearPattern(): void {
    for (const row of pattern) for (const s of row) s.set(false);
    saveState();
  }

  function toggleStep(v: number, s: number): void {
    const on = !pattern[v][s].get();
    pattern[v][s].set(on);
    saveState();
    // Audition the voice when turning it on — instant feedback while the
    // transport isn't running, otherwise rely on the next step trigger.
    if (on && !playing.get()) {
      ensureAudio();
      VOICES[v].play(getAudioCtx(), getMasterGain(), getAudioCtx().currentTime, 1);
    }
  }

  cx.action("toggle-play", togglePlay);
  cx.action("clear-pattern", clearPattern);
  cx.bindKeys({ " ": "toggle-play" });

  // Stop the transport if the page is going away (bfcache restore must not
  // resume a phantom groove). Worker-lib-legal: globalThis.addEventListener.
  globalThis.addEventListener("pagehide", stop);

  // ── Toolbar ─────────────────────────────────────────────────────────
  // Groove-specific accents over the shared cb-toolbar chrome. Hover/press
  // are JS refinements (inline styles override the base :hover rules), and
  // the is-playing face writes the BASE layer so hover still wins over it —
  // matching the classic rule specificity.
  const grooveBtn = (btn: ToolButton): ToolButton =>
    btn
      .bg(bgWindow())
      .color(ACCENT)
      .hover((s) => s.bg(accent(0.18)))
      .active((s) => s.bg(chrome40).color(bgWindow()));

  const playBtn = grooveBtn(
    new ToolButton()
      .tooltip("Play/Stop")
      .child(
        new Icon("play")
          .size(11)
          .lineHeight(1)
          .bindName(computed(() => (playing.get() ? "stop" : "play"))),
      )
      .onClick(() => cx.dispatch("toggle-play")),
  );
  playBtn.own(
    effect(() => {
      if (playing.get()) playBtn.bg(chrome40).color(bgWindow());
      else playBtn.bg(bgWindow()).color(ACCENT);
    }),
  );

  const bpmInput = new Input({ bare: true })
    .attr("type", "number")
    .attr("min", "40")
    .attr("max", "240")
    .attr("step", "1")
    .value(String(bpm))
    .w(48)
    .h(22)
    .padY(0)
    .padX(4)
    .border(chrome40)
    .bg(bgWindow())
    .color(ACCENT)
    .size(14)
    .align("right")
    .onInput((v) => {
      bpm = clampBpm(Number(v));
      saveState();
    })
    .on("change", () => bpmInput.value(String(bpm)));

  const toolbar = new Toolbar()
    .gap(6)
    .padY(4)
    .padX(8)
    .borderBottom(chrome40)
    .bg(bgButton())
    .color(ACCENT)
    .child(playBtn)
    .child(
      // Classic was inline-flex, but flex items blockify — identical here.
      new FieldLabel()
        .tooltip("Beats per minute")
        .flexRow()
        .items("center")
        .gap(4)
        .size(14)
        .letterSpacing(0.04)
        .child(new Span().text("BPM"))
        .child(bpmInput),
    )
    .child(
      grooveBtn(new ToolButton("CLEAR").tooltip("Clear all steps")).onClick(() =>
        cx.dispatch("clear-pattern"),
      ),
    )
    .child(new Box().grow())
    .child(
      new Label()
        .size(14)
        .color(accent(0.85))
        .letterSpacing(0.04)
        .minW(56)
        .align("right")
        .bindText(readout),
    );

  // ── Grid ────────────────────────────────────────────────────────────
  const grid = new Box()
    .gridCols(`${LABEL_W}px repeat(16, ${CELL}px)`)
    .gridAutoRows(CELL)
    .gap(2)
    .p(8)
    .scroll()
    .alignContent("start");

  for (let v = 0; v < VOICES.length; v++) {
    grid.child(
      new Label()
        .flexRow()
        .justify("end")
        .padR(8)
        .size(14)
        .color(accent(0.8))
        .letterSpacing(0.04)
        .text(VOICES[v].label),
    );
    for (let s = 0; s < STEP_COUNT; s++) {
      grid.child(cellWidget(v, s));
    }
  }

  function cellWidget(v: number, s: number): Widget {
    const on = pattern[v][s];
    const hovered = signal(false);
    const isCurrent = computed(() => playing.get() && currentStep.get() === s);
    const w = new Box()
      .cursor("pointer")
      .transition("background-color 80ms ease")
      .on("pointerenter", () => hovered.set(true))
      .on("pointerleave", () => hovered.set(false))
      .on("mousedown", (e) => {
        if ((e as Event & { button: number }).button !== 0) return;
        toggleStep(v, s);
        e.preventDefault();
      });
    // One effect owns the whole face: the on/current/hover combinations
    // interleave in ways the fixed hover/selected layer order can't express
    // (classic: hover beats is-on, is-on+is-current beats both).
    w.own(
      effect(() => {
        const isOn = on.get();
        const cur = isCurrent.get();
        const hov = hovered.get();
        w.bg(
          isOn
            ? cur
              ? accent(1)
              : hov
                ? accent(0.85)
                : accent(0.7)
            : hov
              ? accent(0.12)
              : s % 4 === 0
                ? accent(0.06) // darker tint on downbeat columns
                : bgWindow(),
        );
        w.border(isOn ? accent(0.85) : chrome40);
        w.outline(cur ? `1px solid ${ACCENT}` : "none");
        if (cur) w.outlineOffset(-1);
      }),
    );
    return w;
  }

  // ── Assembly ────────────────────────────────────────────────────────
  const root = new Window(cx.chrome)
    .fill()
    .bg(bgWindow())
    .minH(40 + 8 * CELL + 16)
    .child(toolbar)
    .child(grid.grow().minH(0));
  // Mobile: the 16-step grid is wider than a phone — no body min-width, the
  // grid (overflow:auto) scrolls horizontally instead of clipping.
  if (!isMobile()) root.minW(LABEL_W + 16 * CELL + 24);

  return { root, stopTransport: stop };
}

export function buildGrooveView(chrome: WindowChrome): GrooveView {
  const { stopTransport, dispose } = mountView(chrome, grooveView);
  return {
    stopTransport,
    dispose: () => {
      stopTransport();
      dispose();
    },
  };
}
