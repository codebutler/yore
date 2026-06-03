// Functional probe for pc-os/pointer.
//
// Validates that beginDrag and beginMarquee work from inside a compartment:
//   - Dragging the purple box fires onStart/onMove/onEnd with frozen DragPoint
//     values (all numbers, no DOM refs).
//   - Right-clicking the canvas area starts a marquee; the reported hit ids are
//     displayed as plain strings.
//
// This is NOT a shipping app — used by pointer-probe-e2e to confirm the gesture
// engines behave correctly end-to-end. The app receives the module from the
// elevated module map (chrome-only in production; probe runs as a chrome app
// in the test harness).
import { Window, Box, Text } from "pc-ui";
import { createSignal } from "solid";
import { beginDrag, beginMarquee } from "pc-os/pointer";
import type { DragPoint, MarqueeRect } from "pc-os/pointer";

export function App() {
  const [dragLog, setDragLog] = createSignal("idle");
  const [marqueeLog, setMarqueeLog] = createSignal("idle");
  let cancelDrag: (() => void) | null = null;
  let cancelMarquee: (() => void) | null = null;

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

  // ── Marquee area ───────────────────────────────────────────────────────────

  // Two fake targets with known positions — the probe verifies hit detection.
  const fakeTargets = [
    { id: "icon-a", rect: { left: 10, top: 10, right: 60, bottom: 60 } },
    { id: "icon-b", rect: { left: 80, top: 10, right: 140, bottom: 60 } },
  ];

  function onAreaPointerDown(e: { clientX: number; clientY: number }) {
    cancelMarquee?.();
    cancelMarquee = beginMarquee({
      startX: e.clientX,
      startY: e.clientY,
      thresholdPx: 3,
      targets: () => fakeTargets,
      onUpdate(rect: MarqueeRect, hitIds: string[]) {
        setMarqueeLog(`rect w=${rect.w.toFixed(0)} h=${rect.h.toFixed(0)} hits=[${hitIds.join(",")}]`);
      },
      onEnd(hitIds: string[]) {
        setMarqueeLog(`done hits=[${hitIds.join(",")}]`);
        cancelMarquee = null;
      },
    });
  }

  return (
    <Window title="Pointer Probe" width={340} height={300}>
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

        <Text style={{ font: "14px 'VT323', monospace" }}>Marquee area:</Text>
        <Box
          data-probe-marquee="area"
          style={{
            width: "200px", height: "80px",
            border: "1px dashed rgb(var(--c-fg) / 0.4)",
            position: "relative",
          }}
          onPointerDown={onAreaPointerDown}
        />
        <Text data-probe-marquee-log style={{ font: "13px 'VT323', monospace" }}>
          {() => marqueeLog()}
        </Text>

      </Box>
    </Window>
  );
}
