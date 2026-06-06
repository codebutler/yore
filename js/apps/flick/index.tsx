// Flick — the v2 ASCIImation player (port of legacy/apps/flick). A singleton
// window: a monospace stage rendering the current 13×67 frame, a transport row
// (play/pause + SeekBar frame-scrub + a time|frames progress readout), and Space
// to play/stop. The bundled Star Wars asciimation loads via pc-os/assets (the
// allowlisted asset seam — no fetch in the compartment); the pure frame parser is
// js/apps/flick/asciimation.ts. DEFERRED (#81): the HTML5 <video> backend (needs
// pc-os/media; asciimation has no <video> dep) + fitFont auto-scale-on-resize
// (no ResizeObserver in the compartment — the stage uses a fixed grid font).
import { Window, VStack, HStack, Box, Text, Button, SeekBar } from "pc-ui";
import type { StyleObject, ElementSpec } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { loadText } from "pc-os/assets";
import { timeout } from "pc-os/time";
import { get as storageGet, set as storageSet } from "pc-os/storage";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { parseAsciimation, totalDurationMs, TICK_MS, type AsciiFrame } from "./asciimation.ts";

const MOVIE = "movies/starwars";
const PROGRESS_MODE_KEY = "flick-progress-mode";
const FRAME_COLS = 67;

const BODY: StyleObject = { width: "100%", height: "100%", minHeight: "0", boxSizing: "border-box", background: "rgb(var(--c-fg) / 0.04)" };
const STAGE: StyleObject = { flex: "1 1 auto", minHeight: "0", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", padding: "8px" };
// The 13×67 monospace screen — whiteSpace:pre keeps the frame's spaces + newlines.
const SCREEN: StyleObject = {
  whiteSpace: "pre",
  fontFamily: "'VT323', monospace",
  fontSize: "13px",
  lineHeight: "1.0",
  letterSpacing: "0",
  color: "rgb(var(--c-fg) / 0.92)",
  margin: "0",
};
const TRANSPORT: StyleObject = {
  flex: "0 0 auto", alignItems: "center", gap: "8px", padding: "4px 8px",
  borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
};
const PROGRESS: StyleObject = {
  flex: "0 0 auto", minWidth: "9ch", textAlign: "right", fontFamily: "'VT323', monospace",
  fontSize: "14px", color: "rgb(var(--c-accent) / 0.85)", cursor: "var(--cursor-pointer)",
  fontVariantNumeric: "tabular-nums",
};

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function App() {
  const [frames, setFrames] = createSignal<AsciiFrame[]>([]);
  const [idx, setIdx] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const [mode, setMode] = createSignal<"time" | "frames">(storageGet(PROGRESS_MODE_KEY) === "frames" ? "frames" : "time");

  // The active frame-dwell timer's canceller (pc-os/time, no host setTimeout).
  let cancelTimer: (() => void) | null = null;

  // Load the bundled asciimation through the allowlisted asset seam, parse, show
  // frame 0 (paused — v1 starts on the play button, doesn't auto-play).
  void (async () => {
    try {
      setFrames(parseAsciimation(await loadText(MOVIE)));
    } catch (e) {
      console.error("[flick] load failed", e);
    }
  })();

  const stop = (): void => {
    if (cancelTimer) { cancelTimer(); cancelTimer = null; }
    setPlaying(false);
  };
  // Schedule the NEXT frame after the CURRENT frame's dwell, then reschedule —
  // the v1 asciimation scheduleNext loop, on pc-os/time.
  const scheduleNext = (): void => {
    const fs = frames();
    if (!fs.length) return;
    const dwell = fs[idx()].delay * TICK_MS;
    cancelTimer = timeout(dwell, () => {
      setIdx((i) => (fs.length ? (i + 1) % fs.length : 0));
      scheduleNext();
    });
  };
  const play = (): void => {
    if (!frames().length || playing()) return;
    setPlaying(true);
    scheduleNext();
  };
  const togglePlay = (): void => { if (playing()) stop(); else play(); };
  onCleanup(stop);

  // SeekBar scrub (frame-index units): pause while dragging, preview each frame,
  // resume if it was playing (v1 onScrubStart/onScrub/onScrubEnd).
  let wasPlaying = false;
  const onScrubStart = (): void => { wasPlaying = playing(); stop(); };
  const onScrub = (v: number): void => {
    const fs = frames();
    if (fs.length) setIdx(Math.max(0, Math.min(fs.length - 1, v)));
  };
  const onScrubEnd = (): void => { if (wasPlaying) play(); };

  const progressText = (): string => {
    const fs = frames();
    if (!fs.length) return "— / —";
    if (mode() === "frames") return `${idx() + 1} / ${fs.length}`;
    return `${formatTime(fs[idx()].startMs)} / ${formatTime(totalDurationMs(fs))}`;
  };
  const toggleMode = (): void => {
    const next = mode() === "time" ? "frames" : "time";
    setMode(next);
    storageSet(PROGRESS_MODE_KEY, next);
  };

  // Space toggles play/stop (ignored while typing in a field — v1 keydown).
  // Registered under the window's instanceKey (via onInstanceKey) — the broker
  // routes by instanceKey, not the appId.
  let offKey: (() => void) | null = null;
  const handleKey = (e: KeyEvent): boolean => {
    if (isTextInput(e)) return false;
    if ((e.key === " " || e.code === "Space") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      togglePlay();
      return true;
    }
    return false;
  };
  onCleanup(() => offKey?.());

  // Reactive play/pause button — the icon follows `playing`, so the slot re-renders
  // the Button (infrequent: only on a play/pause toggle) with the current glyph.
  const playButton = (): ElementSpec => (
    <Button icon={playing() ? "px-pause" : "px-play"} iconOnly onClick={togglePlay} data-flick-play="" />
  );

  return (
    <Window title="Flick" width={540} height={320} minWidth={360} minHeight={220} singleton captureKeyboard
      onInstanceKey={(k: string) => { offKey = pushWindowHandler(k, handleKey); }}>
      <VStack style={BODY}>
        <Box style={STAGE}>
          <Text data-flick-screen="" style={{ ...SCREEN, width: `${FRAME_COLS}ch` }}>
            {() => frames()[idx()]?.body ?? ""}
          </Text>
        </Box>
        <HStack style={TRANSPORT}>
          {playButton}
          <SeekBar
            value={() => idx()}
            max={() => Math.max(0, frames().length - 1)}
            onScrubStart={onScrubStart}
            onScrub={onScrub}
            onScrubEnd={onScrubEnd}
            ariaLabel="Seek frame"
            style={{ flex: "1 1 auto" }}
          />
          <Box style={PROGRESS} data-flick-progress="" onClick={toggleMode}>
            <Text>{() => progressText()}</Text>
          </Box>
        </HStack>
      </VStack>
    </Window>
  );
}
