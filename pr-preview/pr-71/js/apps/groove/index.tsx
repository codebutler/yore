// Groove — the v2 drum-machine step sequencer (port of legacy/apps/groove). 8
// synthesized voices × 16 sixteenth-note steps, scheduled with the standard
// Chris-Wilson lookahead pattern on pc-os/time over the pc-os/audio clock; a
// per-step playhead + "N/16" readout, a BPM field, click-a-cell preview, and
// pattern persistence. The voices are inert VoiceSpecs (./voices.ts) the host
// synthesizes — no AudioNode crosses the compartment. Space toggles play/stop.
import { Window, VStack, Box, Text, Button, Input } from "pc-ui";
import type { StyleObject, ElementSpec } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import { now as audioNow, play as audioPlay, resume as audioResume } from "pc-os/audio";
import { interval, frame } from "pc-os/time";
import { getJson as storageGetJson, setJson as storageSetJson } from "pc-os/storage";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { VOICES } from "./voices.ts";

const STEP_COUNT = 16;
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_S = 0.1;
const STORAGE_KEY = "groove-state";

// Attach v1's hover tooltip via the host channel (the per-element tooltip
// manager wires it — never a native title=""), matching widgets/tool-button.
const withTooltip = (spec: ElementSpec, text: string): ElementSpec => {
  spec.host = { ...spec.host, tooltip: { text } };
  return spec;
};

const clampBpm = (v: number): number => (Number.isFinite(v) ? Math.max(40, Math.min(240, Math.round(v))) : 120);
const blankPattern = (): boolean[][] => VOICES.map(() => Array.from({ length: STEP_COUNT }, () => false));

interface Saved { pattern: boolean[][]; bpm: number; }
function loadSaved(): Saved {
  const raw = storageGetJson<{ pattern?: unknown; bpm?: unknown }>(STORAGE_KEY);
  const pattern = blankPattern();
  if (raw && Array.isArray(raw.pattern)) {
    for (let v = 0; v < VOICES.length && v < raw.pattern.length; v++) {
      const row = raw.pattern[v];
      if (Array.isArray(row)) for (let s = 0; s < STEP_COUNT && s < row.length; s++) pattern[v][s] = !!row[s];
    }
  }
  return { pattern, bpm: clampBpm(typeof raw?.bpm === "number" ? raw.bpm : 120) };
}

// ── Styles (verbatim emotion port of legacy/apps/groove/style.css) ─────────────
const BODY: StyleObject = { width: "100%", height: "100%", minHeight: "0", gap: "0", background: "var(--bg-window)", boxSizing: "border-box" };
const TOOLBAR: StyleObject = {
  flex: "0 0 auto", display: "flex", alignItems: "center", gap: "6px", padding: "4px 8px",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.4)", background: "var(--bg-button)", color: "rgb(var(--c-accent))",
};
// A groove toolbar button: bordered, bg-window fill, accent text (overrides the
// shared toolbar baseline, per the v1 `.groove-toolbar .cb-toolbar-btn` rule).
const GROOVE_BTN: StyleObject = {
  height: "24px", minHeight: "24px", borderRadius: "0", padding: "0 8px",
  border: "1px solid rgb(var(--c-accent) / 0.4)", background: "var(--bg-window)", color: "rgb(var(--c-accent))",
  "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.4)", color: "var(--bg-window)" },
};
const PLAY_BTN: StyleObject = { ...GROOVE_BTN, width: "30px", minWidth: "30px", padding: "0" };
const PLAY_BTN_ON: StyleObject = { background: "rgb(var(--c-accent) / 0.4)", color: "var(--bg-window)" };
const BPM_WRAP: StyleObject = { display: "inline-flex", alignItems: "center", gap: "4px", fontFamily: "'VT323', monospace", fontSize: "14px", letterSpacing: "0.04em", color: "rgb(var(--c-accent))" };
const BPM_INPUT: StyleObject = {
  width: "48px", height: "22px", padding: "0 4px", textAlign: "right", borderRadius: "0",
  border: "1px solid rgb(var(--c-accent) / 0.4)", background: "var(--bg-window)", color: "rgb(var(--c-accent))",
};
const SPACER: StyleObject = { flex: "1 1 auto" };
const READOUT: StyleObject = { fontFamily: "'VT323', monospace", fontSize: "14px", color: "rgb(var(--c-accent) / 0.85)", letterSpacing: "0.04em", minWidth: "56px", textAlign: "right" };
const GRID: StyleObject = {
  flex: "1 1 auto", minHeight: "0", display: "grid",
  gridTemplateColumns: `64px repeat(${STEP_COUNT}, 28px)`, gridAutoRows: "28px",
  gap: "2px", padding: "8px", overflow: "auto", alignContent: "start",
};
const ROW_LABEL: StyleObject = {
  display: "flex", alignItems: "center", justifyContent: "flex-end", paddingRight: "8px",
  fontFamily: "'VT323', monospace", fontSize: "14px", color: "rgb(var(--c-accent) / 0.8)", letterSpacing: "0.04em",
};
// Cell chrome — all state branches are emotion selectors keyed off data-beat
// (static every-4th-step tint), data-on (pattern), and data-current (playhead),
// matching v1's `.groove-cell` / `[data-beat]` / `.is-on` / `.is-current` rules.
const CELL: StyleObject = {
  border: "1px solid rgb(var(--c-accent) / 0.4)", background: "var(--bg-window)",
  cursor: "var(--cursor-pointer)", boxSizing: "border-box", transition: "background-color 80ms ease",
  "&[data-beat]": { background: "rgb(var(--c-accent) / 0.06)" },
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&[data-on]": { background: "rgb(var(--c-accent) / 0.7)", borderColor: "rgb(var(--c-accent) / 0.85)" },
  "&[data-on]:hover": { background: "rgb(var(--c-accent) / 0.85)" },
  "&[data-current]": { outline: "1px solid rgb(var(--c-accent))", outlineOffset: "-1px" },
  "&[data-on][data-current]": { background: "rgb(var(--c-accent))" },
};

export function App() {
  const saved = loadSaved();
  const [pattern, setPattern] = createSignal<boolean[][]>(saved.pattern);
  const [bpm, setBpm] = createSignal(saved.bpm);
  const [playing, setPlaying] = createSignal(false);
  const [playhead, setPlayhead] = createSignal(-1);

  // Persist pattern + bpm on any change (idempotent on mount).
  createEffect(() => { storageSetJson(STORAGE_KEY, { pattern: pattern(), bpm: bpm() }); });

  const secondsPerStep = (): number => 60 / Math.max(1, bpm()) / 4;

  // ── Transport / Chris-Wilson lookahead scheduler (pc-os/time + audio clock) ──
  let cancelSched: (() => void) | null = null;
  let cancelFrame: (() => void) | null = null;
  let nextNoteTime = 0;
  let schedStep = 0;
  let startTime = 0;

  const scheduleStep = (step: number, when: number): void => {
    const p = pattern();
    for (let v = 0; v < VOICES.length; v++) if (p[v][step]) audioPlay(VOICES[v].spec, when, 1);
  };
  const scheduler = (): void => {
    const horizon = audioNow() + SCHEDULE_AHEAD_S;
    while (nextNoteTime < horizon) {
      scheduleStep(schedStep, nextNoteTime);
      nextNoteTime += secondsPerStep();
      schedStep = (schedStep + 1) % STEP_COUNT;
    }
  };
  // Visual playhead — derived from the audio clock so the highlight tracks what's
  // heard (decoupled from the 25ms scheduler); the signal only changes on a step
  // boundary, so the per-cell effects don't churn every frame.
  const playheadTick = (): void => {
    const step = Math.max(0, Math.floor((audioNow() - startTime) / secondsPerStep())) % STEP_COUNT;
    if (step !== playhead()) setPlayhead(step);
  };
  const stop = (): void => {
    if (cancelSched) { cancelSched(); cancelSched = null; }
    if (cancelFrame) { cancelFrame(); cancelFrame = null; }
    setPlaying(false);
    setPlayhead(-1);
  };
  const play = (): void => {
    if (playing()) return;
    void audioResume(); // satisfy the autoplay policy on the play gesture
    startTime = audioNow() + 0.05;
    nextNoteTime = startTime;
    schedStep = 0;
    setPlaying(true);
    setPlayhead(0);
    cancelSched = interval(LOOKAHEAD_MS, scheduler);
    cancelFrame = frame(playheadTick);
  };
  const togglePlay = (): void => { if (playing()) stop(); else play(); };
  onCleanup(stop);

  const toggleCell = (v: number, s: number): void => {
    const willBeOn = !pattern()[v][s];
    const next = pattern().map((row) => row.slice());
    next[v][s] = willBeOn;
    setPattern(next);
    // Audition the voice when turning it on while stopped (v1 parity).
    if (willBeOn && !playing()) { void audioResume(); audioPlay(VOICES[v].spec, audioNow(), 1); }
  };
  const clear = (): void => { setPattern(blankPattern()); };

  const onBpmInput = (val: string): void => { const n = Number(val); if (Number.isFinite(n)) setBpm(clampBpm(n)); };

  // Space toggles play/stop. Registered under the window's instanceKey (via the
  // Window's onInstanceKey) — the broker routes by instanceKey, not the appId.
  let offKey: (() => void) | null = null;
  const handleKey = (e: KeyEvent): boolean => {
    if (isTextInput(e)) return false;
    if ((e.key === " " || e.code === "Space") && !e.metaKey && !e.ctrlKey && !e.altKey) { togglePlay(); return true; }
    return false;
  };
  onCleanup(() => offKey?.());

  const playButton = (): ElementSpec => withTooltip(
    <Button variant="toolbar" icon={playing() ? "px-stop" : "px-play"} iconOnly onClick={togglePlay}
      data-groove-play={playing() ? "playing" : ""}
      style={playing() ? { ...PLAY_BTN, ...PLAY_BTN_ON } : PLAY_BTN} />,
    "Play/Stop",
  );

  // A cell: built once; data-on/data-current toggle reactively (the colours are
  // pure emotion branches on CELL), data-beat is the static every-4th-step tint.
  const cell = (v: number, s: number): ElementSpec => (
    <Box
      style={CELL}
      data-groove-cell={`${v}:${s}`}
      data-beat={s % 4 === 0 ? "" : undefined}
      onClick={() => toggleCell(v, s)}
      controllerRef={(h) => {
        createEffect(() => h.setAttribute("data-on", pattern()[v][s] ? "" : null));
        createEffect(() => h.setAttribute("data-current", playhead() === s ? "" : null));
      }}
    />
  );

  return (
    <Window title="Groove" width={580} height={320} minWidth={536} minHeight={280} singleton captureKeyboard
      onInstanceKey={(k: string) => { offKey = pushWindowHandler(k, handleKey); }}>
      <VStack style={BODY}>
        <Box style={TOOLBAR}>
          {playButton}
          {withTooltip(
            <Box style={BPM_WRAP}>
              <Text>BPM</Text>
              <Input type="number" min={40} max={240} step={1} value={String(bpm())} style={BPM_INPUT}
                data-groove-bpm="" onInput={onBpmInput} />
            </Box>,
            "Beats per minute",
          )}
          {withTooltip(
            <Button variant="toolbar" onClick={clear} style={{ ...GROOVE_BTN }} data-groove-clear="">CLEAR</Button>,
            "Clear all steps",
          )}
          <Box style={SPACER} />
          <Text style={READOUT}>{() => `${(playhead() < 0 ? 0 : playhead()) + 1}/16`}</Text>
        </Box>
        <Box style={GRID}>
          {VOICES.flatMap((voice, v) => [
            <Text style={ROW_LABEL}>{voice.label}</Text>,
            ...Array.from({ length: STEP_COUNT }, (_, s) => cell(v, s)),
          ])}
        </Box>
      </VStack>
    </Window>
  );
}
