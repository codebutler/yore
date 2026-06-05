// Functional probe for pc-os/pointer.
//
// Validates that beginDrag works from inside a compartment: dragging the purple
// box fires onStart/onMove/onEnd with frozen DragPoint values (all numbers, no
// DOM refs). (Rubber-band marquee is no longer a capability — it's composed
// above the platform from beginDrag + the inert Marquee widget; the desktop's
// own e2e exercises that path.)
//
// This is NOT a shipping app — used by pointer-probe-e2e to confirm the drag
// engine behaves correctly end-to-end. The app receives the module from the
// elevated module map (chrome-only in production; probe runs as a chrome app
// in the test harness).
import { Window, Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { beginDrag } from "pc-os/pointer";
import type { DragPoint } from "pc-os/pointer";

export function App() {
  const [dragLog, setDragLog] = createSignal("idle");
  let cancelDrag: (() => void) | null = null;

  // ── Drag target ────────────────────────────────────────────────────────────

  // Capture a controllerRef so we can setPointerCapture (host-side numeric id).
  let boxCtrl: { setPointerCapture(id: number): void } | null = null;

  function onPointerDown(e: { pointerId: number; clientX: number; clientY: number }) {
    const { pointerId, clientX, clientY } = e;
    boxCtrl?.setPointerCapture(pointerId);

    cancelDrag?.();
    cancelDrag = beginDrag({
      pointerId,
      startX: clientX,
      startY: clientY,
      thresholdPx: 3,
      onStart(p: DragPoint) {
        setDragLog(`start dx=${p.dx.toFixed(0)} dy=${p.dy.toFixed(0)}`);
      },
      onMove(p: DragPoint) {
        setDragLog(`move dx=${p.dx.toFixed(0)} dy=${p.dy.toFixed(0)}`);
      },
      onEnd(p: DragPoint) {
        setDragLog(`end dx=${p.dx.toFixed(0)} dy=${p.dy.toFixed(0)}`);
        cancelDrag = null;
      },
      onCancel() {
        setDragLog("cancelled");
        cancelDrag = null;
      },
    });
  }

  return (
    <Window title="Pointer Probe" width={340} height={220}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "12px", padding: "12px" }}>

        <Text style={{ font: "14px 'VT323', monospace" }}>Drag the box:</Text>
        <Box
          data-probe-drag="target"
          style={{
            width: "80px", height: "80px",
            background: "rgb(var(--c-accent) / 0.7)",
            borderRadius: "4px",
            cursor: "var(--cursor-grab)",
          }}
          onPointerDown={onPointerDown}
          controllerRef={(c) => { boxCtrl = c; }}
        />
        <Text data-probe-drag-log style={{ font: "13px 'VT323', monospace" }}>
          {() => dragLog()}
        </Text>

      </Box>
    </Window>
  );
}
