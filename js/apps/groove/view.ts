// Groove view (sdk/gui toolkit, DOM-free) — drum-machine step sequencer.
// 8 voices × 16 sixteenth-notes. UI-only per .claude/rules/gui-apps.md: the
// real-time transport (the Chris-Wilson lookahead scheduler + rAF playhead)
// lives in sequencer.ts; the view wires widgets to its signals and dispatches
// actions into it.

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
  bgWindow,
  type Signal,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../audio.ts";
import { isMobile } from "../../mobile.ts";
import { VOICES } from "./drums.ts";
import { createSequencer, type SequencerVoice } from "./sequencer.ts";
import { STEP_COUNT, clampBpm, loadState, saveState as persistState } from "./store.ts";

const CELL = 28; // --groove-cell
const LABEL_W = 64; // --groove-label-w
const chrome40 = accent(0.4); // --groove-chrome

export interface GrooveView {
  stopTransport(): void;
  dispose(): void;
}

function grooveView(cx: ViewCx): { root: Window; stopTransport(): void; cleanup(): void } {
  const saved = loadState();
  // Cell on/off state — one signal per cell so a toggle repaints one cell.
  const pattern: Signal<boolean>[][] = saved.pattern.map((row) => row.map((on) => signal(on)));
  let bpm = saved.bpm;
  // Transport engine (sequencer.ts) — the view reads its playing/playhead
  // signals and injects the audio seams it schedules through.
  const seq = createSequencer({
    pattern,
    voices: VOICES as unknown as readonly SequencerVoice[],
    getBpm: () => bpm,
    ensureAudio,
    // The sequencer only calls this after ensureAudio(), so the context exists.
    getAudioCtx: () => getAudioCtx()!,
    getMasterGain,
  });
  const { playing, playhead: currentStep } = seq;
  const readout = computed(() =>
    playing.get() && currentStep.get() >= 0 ? `${currentStep.get() + 1}/16` : "1/16",
  );

  function saveState(): void {
    persistState({
      pattern: pattern.map((row) => row.map((s) => s.get())),
      bpm,
    });
  }

  function togglePlay(): void {
    if (playing.get()) seq.stop();
    else seq.start();
  }

  function clearPattern(): void {
    for (const row of pattern) for (const s of row) s.set(false);
    saveState();
  }

  function toggleStep(v: number, s: number): void {
    const on = !pattern[v][s].get();
    pattern[v][s].set(on);
    saveState();
    seq.toggleStepAudition(v, on);
  }

  cx.action("toggle-play", togglePlay);
  cx.action("clear-pattern", clearPattern);
  cx.bindKeys({ " ": "toggle-play" });

  // Stop the transport if the page is going away (bfcache restore must not
  // resume a phantom groove). Worker-lib-legal: globalThis.addEventListener.
  // Removed at dispose (mirrors flick's onPagehide) — otherwise a quit +
  // relaunch stacks a new listener on every mount, each stale one calling
  // into a torn-down view's closure.
  const onPagehide = () => seq.stop();
  globalThis.addEventListener("pagehide", onPagehide);

  // ── Toolbar ─────────────────────────────────────────────────────────
  // Standard yore-toolbar chrome — the play button's is-playing indicator uses
  // the shared toolstate convention (Sheet/Write's Bold/Italic pressed-down
  // look), not a hand-rolled hover/press recipe.
  const playBtn = new ToolButton()
    .tooltip("Play/Stop")
    .child(
      new Icon("play")
        .size(11)
        .lineHeight(1)
        .bindName(computed(() => (playing.get() ? "stop" : "play"))),
    )
    .selected(playing, (s) => s.bg(accent(0.22)).border(accent(0.7)))
    .onClick(() => cx.dispatch("toggle-play"));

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
    .color(accent())
    .size(14)
    .align("right")
    .onInput((v) => {
      bpm = clampBpm(Number(v));
      saveState();
    })
    .on("change", () => bpmInput.value(String(bpm)));

  const toolbar = new Toolbar()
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
        .color(accent())
        .child(new Span().text("BPM"))
        .child(bpmInput),
    )
    .child(
      new ToolButton("CLEAR")
        .tooltip("Clear all steps")
        .onClick(() => cx.dispatch("clear-pattern")),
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
      .transition("background-color", 80)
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
        w.outline(cur ? `1px solid ${accent()}` : "none");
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

  return {
    root,
    stopTransport: () => seq.stop(),
    cleanup: () => globalThis.removeEventListener("pagehide", onPagehide),
  };
}

export function buildGrooveView(chrome: WindowChrome): GrooveView {
  const { stopTransport, cleanup, dispose } = mountView(chrome, grooveView);
  return {
    stopTransport,
    dispose: () => {
      stopTransport();
      cleanup();
      dispose();
    },
  };
}
