// Functional probe for pc-os/visual (full-window visual mount).
//
// Validates that a chrome compartment can mount a full-viewport canvas and
// drive frame-based drawing without ever holding a DOM reference:
//   - mount({ layer: 'background' }) creates the canvas.
//   - pc-os/time.frame drives a rAF loop that calls surface.redraw each tick.
//   - onResize fires with {w,h} numbers (no Entry, no Node).
//   - unmount() removes the canvas.
//   - The e2e confirms [data-visual-canvas] is present while active and absent
//     after unmount.
//
// NOT a shipping app — used by visual-mount-probe-e2e.
import { Window, Box, Text } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { frame } from "pc-os/time";
import { mount } from "pc-os/visual";
import type { DrawSurface } from "pc-ui";

export function App() {
  const [status, setStatus] = createSignal("idle");
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  const [frameCount, setFrameCount] = createSignal(0);

  let surface: ReturnType<typeof mount> | null = null;
  let cancelFrame: (() => void) | null = null;

  function startMount() {
    if (surface) return;
    surface = mount({ layer: "background" });

    const sz = surface.getSize();
    setSize(sz);
    setStatus(`mounted (${sz.w}x${sz.h})`);

    const cancelResize = surface.onResize((s) => {
      setSize(s);
      setStatus(`resized (${s.w}x${s.h})`);
    });

    let count = 0;
    cancelFrame = frame((t: number) => {
      if (!surface) return;
      count += 1;
      setFrameCount(count);
      const activeSurface = surface;
      activeSurface.redraw((s: DrawSurface) => {
        const { w, h } = activeSurface.getSize();
        s.clearRect(0, 0, w, h);
        // Animate a phase indicator so the e2e can confirm draw is live.
        const phase = (t / 2000) % (Math.PI * 2);
        s.fillStyle = `rgb(var(--c-accent) / 0.18)`;
        s.beginPath();
        s.arc(w / 2, h / 2, 60 + Math.sin(phase) * 20, 0, Math.PI * 2);
        s.fill();
      });
    });

    onCleanup(() => {
      cancelResize();
      cancelFrame?.();
      surface?.unmount();
      surface = null;
    });
  }

  function stopMount() {
    cancelFrame?.();
    cancelFrame = null;
    surface?.unmount();
    surface = null;
    setStatus("unmounted");
  }

  return (
    <Window title="Visual Mount Probe" width={300} height={220}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>

        <Box style={{ display: "flex", gap: "8px" }}>
          <Box
            data-probe-visual-start
            style={{
              padding: "4px 10px", border: "1px solid rgb(var(--c-accent) / 0.6)",
              borderRadius: "3px", cursor: "var(--cursor-pointer)",
              font: "14px 'VT323', monospace",
            }}
            onClick={startMount}
          >
            <Text>Mount</Text>
          </Box>
          <Box
            data-probe-visual-stop
            style={{
              padding: "4px 10px", border: "1px solid rgb(var(--c-fg) / 0.4)",
              borderRadius: "3px", cursor: "var(--cursor-pointer)",
              font: "14px 'VT323', monospace",
            }}
            onClick={stopMount}
          >
            <Text>Unmount</Text>
          </Box>
        </Box>

        <Text data-probe-visual-status style={{ font: "13px 'VT323', monospace" }}>
          {() => status()}
        </Text>
        <Text data-probe-visual-size style={{ font: "13px 'VT323', monospace" }}>
          {() => `size: ${size().w}x${size().h}`}
        </Text>
        <Text data-probe-visual-frames style={{ font: "13px 'VT323', monospace" }}>
          {() => `frames: ${frameCount()}`}
        </Text>

      </Box>
    </Window>
  );
}
