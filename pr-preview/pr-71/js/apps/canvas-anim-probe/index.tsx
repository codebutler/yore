// Canvas animation probe (NOT a shipping app) — see scripts/visual/canvas-anim-e2e.mjs.
// Validates the animation infra: a pc-os/time.frame() rAF loop advances a phase
// signal; the Canvas draw READS that signal, so the reactive draw repaints each
// frame (no imperative redraw). A reactive frame counter proves the loop runs.
// The loop is cancelled on teardown via onCleanup (owned by the render root).
import { Window, Box, Canvas, Text } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import type { DrawSurface } from "pc-ui";
import { frame } from "pc-os/time";

export function App() {
  const [frames, setFrames] = createSignal(0);
  const [phase, setPhase] = createSignal(0);
  let count = 0;

  // The draw READS the phase signal, so the host's render-effect re-runs draw
  // whenever the frame loop bumps phase — the reactive paint seam. `s` is the
  // frozen DrawSurface (no narrowing/guard needed — it's the typed boundary).
  const draw = (s: DrawSurface): void => {
    const p = phase();
    s.clearRect(0, 0, 160, 160);
    s.strokeStyle = "rgb(80 120 220)";
    s.lineWidth = 3;
    s.beginPath();
    s.moveTo(80, 80);
    s.lineTo(80 + Math.cos(p) * 64, 80 + Math.sin(p) * 64);
    s.stroke();
  };

  createEffect(() => {
    const cancel = frame((t: number) => {
      setPhase((t / 1000) % (Math.PI * 2));
      count += 1;
      setFrames(count);
    });
    onCleanup(cancel);
  });

  return (
    <Window title="Canvas Anim" width={220} height={260}>
      <Box style={{ display: "flex", flexDirection: "column", alignItems: "center", padding: "12px", gap: "8px" }}>
        <Canvas
          width={160}
          height={160}
          draw={draw}
          style={{ border: "1px solid rgb(var(--c-accent) / 0.4)" }}
        />
        <Text style={{ fontFamily: "'VT323', monospace" }}>{() => `frames: ${frames()}`}</Text>
      </Box>
    </Window>
  );
}
