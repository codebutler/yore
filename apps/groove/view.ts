// Groove view (sdk/gui toolkit, DOM-free) — drum-machine step sequencer.
// 8 voices × 16 sixteenth-notes. UI-only per .claude/rules/gui-apps.md: the
// real-time transport (the Chris-Wilson lookahead scheduler + rAF playhead)
// lives in sequencer.ts; the view wires widgets to its signals and dispatches
// actions into it.

import {
  Box,
  Icon,
  Input,
  Toolbar,
  Widget,
  accentColor as accent,
  foregroundColor as foreground,
  windowColor as bgWindow,
  transparentColor as transparent,
  Style,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { onPageHide } from "../../sdk/platform/lifecycle.ts";
import { ensureAudio, getAudioCtx, getMasterGain } from "../../sdk/platform/audio.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { VOICES } from "./drums.ts";
import { createSequencer } from "./sequencer.ts";
import { STEP_COUNT, clampBpm, loadState, saveState as persistState } from "./store.ts";

const CELL = 28; // --groove-cell
const LABEL_W = 64; // --groove-label-w
const chrome40 = accent(0.4); // --groove-window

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
    voices: VOICES,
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
  // resume a phantom groove). Disposed at cleanup — otherwise a quit +
  // relaunch stacks a new listener on every mount, each stale one calling
  // into a torn-down view's closure.
  const stopPageHide = onPageHide(() => seq.stop());

  // ── Toolbar ─────────────────────────────────────────────────────────
  // Standard yore-toolbar window — the play button's is-playing indicator uses
  // the shared toolstate convention (Sheet/Write's Bold/Italic pressed-down
  // look), not a hand-rolled hover/press recipe.
  const playBtn = new Button()
    .look("tool")
    .tooltip("Play/Stop")
    .ariaLabel("Play or stop")
    .border(foreground(0.9), 0)
    .background(transparent())
    .child(
      new Icon("play")
        .size(11)
        .lineHeight(1)
        .bindName(computed(() => (playing.get() ? "stop" : "play"))),
    )
    .bindPressed(playing)
    .onClick(() => {
      cx.dispatch("toggle-play");
    });

  const bpmInput = new Input({ bare: true })
    .numeric({ min: 40, max: 240, step: 1 })
    .value(String(bpm))
    .w(48)
    .h(22)
    .padY(0)
    .padX(4)
    .border(chrome40)
    .background(bgWindow())
    .foreground(accent())
    .size(14)
    .align("right")
    .onInput((v) => {
      bpm = clampBpm(Number(v));
      saveState();
    })
    .onBlurValue(() => bpmInput.value(String(bpm)));

  const toolbar = new Toolbar()
    .child(playBtn)
    .child(
      // Classic was inline-flex, but flex items blockify — identical here.
      new Text()
        .style("caption")
        .tooltip("Beats per minute")
        .flexRow()
        .items("center")
        .gap(4)
        .size(14)
        .letterSpacing(0.04)
        .foreground(accent())
        .child(new Text().style("inline").text("BPM"))
        .child(bpmInput),
    )
    .child(
      new Button("CLEAR")
        .look("tool")
        .tooltip("Clear all steps")
        .onClick(() => {
          cx.dispatch("clear-pattern");
        }),
    )
    .child(new Box().grow())
    .child(
      new Text()
        .size(14)
        .foreground(accent(0.85))
        .letterSpacing(0.04)
        .minW(56)
        .align("right")
        .bindText(readout),
    );

  // ── Grid ────────────────────────────────────────────────────────────
  const grid = new Box().flexCol().gap(2).p(8).scroll();

  for (let v = 0; v < VOICES.length; v++) {
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(2)
      .flexNone()
      .child(
        new Text()
          .w(LABEL_W)
          .h(CELL)
          .flexRow()
          .items("center")
          .justify("end")
          .padR(8)
          .size(14)
          .foreground(accent(0.8))
          .letterSpacing(0.04)
          .text(VOICES[v].label),
      );
    for (let s = 0; s < STEP_COUNT; s++) {
      row.child(cellWidget(v, s));
    }
    grid.child(row);
  }

  function cellWidget(v: number, s: number): Widget {
    const on = pattern[v][s];
    const isCurrent = computed(() => playing.get() && currentStep.get() === s);
    const w = new Button()
      .look("ghost")
      .w(CELL)
      .h(CELL)
      .minW(0)
      .p(0)
      .rounded(0)
      .ariaLabel(`${VOICES[v].label} step ${s + 1}`)
      .bindPressed(on)
      .cursor("pointer")
      .motion(["background", "border"], 80)
      .onClick(() => toggleStep(v, s));
    // One effect owns the base face and its dynamic hover refinement. The
    // playhead/on combinations interleave, but remain typed retained paint.
    w.own(
      effect(() => {
        const isOn = on.get();
        const cur = isCurrent.get();
        w.background(
          isOn ? (cur ? accent(1) : accent(0.7)) : s % 4 === 0 ? accent(0.06) : bgWindow(),
        );
        w.border(isOn ? accent(0.85) : chrome40);
        w.outline(cur ? accent() : transparent(), cur ? 1 : 0, -1);
        w.hover(new Style().background(isOn ? (cur ? accent(1) : accent(0.85)) : accent(0.12)));
      }),
    );
    return w;
  }

  // ── Assembly ────────────────────────────────────────────────────────
  const root = cx.window;
  root
    .fill()
    .background(bgWindow())
    .minH(40 + 8 * CELL + 16);
  root.child(toolbar).child(grid.grow().minH(0));
  // Mobile: the 16-step grid is wider than a phone — no body min-width, the
  // grid (overflow:auto) scrolls horizontally instead of clipping.
  if (!isMobile()) root.minW(LABEL_W + 16 * CELL + 24);

  return {
    root,
    stopTransport: () => seq.stop(),
    cleanup: () => stopPageHide(),
  };
}

export function buildGrooveView(window: Window): GrooveView {
  const { stopTransport, cleanup, dispose } = mountView(window, grooveView);
  return {
    stopTransport,
    dispose: () => {
      stopTransport();
      cleanup();
      dispose();
    },
  };
}
