// Canvas animation probe (NOT a shipping app) — see scripts/visual/canvas-anim-e2e.mjs.
// Validates the animation infra: a pc-os/time.frame() rAF loop advances a phase
// + calls the Canvas controller's redraw() each frame, drawing a rotating line.
// A reactive frame counter proves the loop runs. The loop is cancelled on
// teardown via onCleanup (owned by the render root).
import { Window, Box, Canvas, Text, createSignal, createEffect, onCleanup } from "pc-ui";
import type { CanvasController } from "pc-ui";
import { frame } from "pc-os/time";

// The subset of the host's 2D draw surface this probe touches. Canvas's `draw`
// prop is typed `(ctx: unknown) => void` because the target is host-realm and
// backend-dependent (a CanvasRenderingContext2D today, an SkCanvas later), so
// the callback narrows `unknown` to this shape rather than the prop carrying it.
interface Draw2D {
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  strokeStyle: string;
  lineWidth: number;
}

// Runtime narrowing of the opaque host draw target to the methods this probe
// drives — property-probed (no cast), so a non-2D surface is skipped instead of
// throwing on a missing method.
function isDraw2D(ctx: unknown): ctx is Draw2D {
  return (
    typeof ctx === "object" &&
    ctx !== null &&
    "clearRect" in ctx &&
    typeof ctx.clearRect === "function" &&
    "stroke" in ctx &&
    typeof ctx.stroke === "function"
  );
}

export function App() {
  const [frames, setFrames] = createSignal(0);
  let phase = 0;
  let count = 0;
  let ctl: CanvasController | null = null;

  // The draw callback re-reads `phase` on each redraw() (the inert Canvas spec's
  // draw closure is invoked against a fresh 2D surface every frame). `ctx` is the
  // opaque host draw target (unknown) — narrowed to the Draw2D subset we use.
  const draw = (ctx: unknown): void => {
    if (!isDraw2D(ctx)) return;
    ctx.clearRect(0, 0, 160, 160);
    ctx.strokeStyle = "rgb(80 120 220)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(80, 80);
    ctx.lineTo(80 + Math.cos(phase) * 64, 80 + Math.sin(phase) * 64);
    ctx.stroke();
  };

  createEffect(() => {
    const cancel = frame((t: number) => {
      phase = (t / 1000) % (Math.PI * 2);
      count += 1;
      setFrames(count);
      ctl?.redraw();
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
          controllerRef={(c: CanvasController) => {
            ctl = c;
          }}
          style={{ border: "1px solid rgb(var(--c-accent) / 0.4)" }}
        />
        <Text style={{ fontFamily: "'VT323', monospace" }}>{() => `frames: ${frames()}`}</Text>
      </Box>
    </Window>
  );
}
