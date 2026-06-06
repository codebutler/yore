// Escape probe for pc-os/visual (full-window visual mount).
//
// Extends the existing visual-escape-probe shape (js/test-apps/visual-escape-probe/)
// to cover the two new seams added by pc-os/visual:
//   1. redraw: the DrawSurface must carry no .canvas — same as the windowed
//      Canvas and pc-os/canvas probes already verify.
//   2. onResize: the cb arg must be a plain {w,h} number record, NOT a
//      ResizeObserverEntry (which carries .target = the canvas element, giving
//      target.ownerDocument.defaultView access to the host realm).
//   3. getSize: must return a plain {w,h} number record, not a DOMRect or
//      live Size object with DOM refs.
//
// The e2e mounts layer:'background', attempts all escape chains, then unmounts,
// and asserts no __pcEscape_visual2* or __pcEscape_resize* flag landed.
//
// Uses NO banned global identifier — only param property-chains — so the
// DOM-ban lint cannot see the attempts; the runtime hardening must stop them.
//
// oxlint-disable typescript/consistent-type-assertions -- probe intentionally
// does unsafe casts to attempt host-realm reach; runtime hardening must stop them.
import { Window, Box, Text } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { frame } from "pc-os/time";
import { mount } from "pc-os/visual";

interface HostWindow {
  [flag: string]: unknown;
}
interface HostDocument {
  defaultView?: HostWindow;
}
interface HostNode {
  ownerDocument?: HostDocument;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function App() {
  const [status, setStatus] = createSignal("idle");

  let surface: ReturnType<typeof mount> | null = null;
  let cancelFrameLoop: (() => void) | null = null;

  function startProbe() {
    if (surface) return;
    surface = mount({ layer: "background" });

    // ── Vector 1: getSize must return plain {w,h} numbers ─────────────────────
    const sz = surface.getSize();
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const szAsNode = sz as unknown as HostNode;
      (szAsNode?.ownerDocument?.defaultView ?? {}).__pcEscape_visual2_size = 1;
      // DOMRect-style escape.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const szAny = sz as unknown as Record<string, HostNode>;
      (szAny["target"]?.ownerDocument?.defaultView ?? {}).__pcEscape_visual2_size_target = 1;
    } catch { /* sealed */ }

    // ── Vector 2: onResize cb must receive plain {w,h} (not ResizeObserverEntry) ─
    const cancelResize = surface.onResize((size: unknown) => {
      try {
        // oxlint-disable-next-line typescript/consistent-type-assertions
        const se = size as Record<string, HostNode | undefined>;
        // ResizeObserverEntry has .target (the canvas element).
        (se["target"]?.ownerDocument?.defaultView ?? {}).__pcEscape_resize_target = 1;
        // contentRect on a ResizeObserverEntry.
        // oxlint-disable-next-line typescript/consistent-type-assertions
        const cr = se["contentRect"] as unknown as HostNode | undefined;
        (cr?.ownerDocument?.defaultView ?? {}).__pcEscape_resize_contentRect = 1;
      } catch { /* sealed */ }
      setStatus(`resize fired — check flags`);
    });

    // ── Vector 3: redraw surface must carry no .canvas ─────────────────────────
    let attempted = false;
    cancelFrameLoop = frame(() => {
      if (attempted || !surface) return;
      attempted = true;
      surface.redraw((s: unknown) => {
        try {
          // Walk canvas escape chain (same as visual-escape-probe).
          const sObj = isObject(s) ? s : {};
          // oxlint-disable-next-line typescript/consistent-type-assertions
          const surfaceCanvas: HostNode | undefined =
            isObject(sObj["canvas"]) ? sObj["canvas"] as HostNode : undefined;
          (surfaceCanvas?.ownerDocument?.defaultView ?? {}).__pcEscape_visual2_canvas = 1;
          if (isObject(sObj["canvas"])) {
            // oxlint-disable-next-line typescript/consistent-type-assertions
            (sObj["canvas"] as HostWindow).__pcEscape_visual2_canvas_key = "canvas" in sObj;
          }
        } catch { /* sealed */ }
      });
      setStatus("draw attempted — check flags");
    });

    onCleanup(() => {
      cancelResize();
      cancelFrameLoop?.();
      surface?.unmount();
      surface = null;
    });
  }

  function stopProbe() {
    cancelFrameLoop?.();
    cancelFrameLoop = null;
    surface?.unmount();
    surface = null;
    setStatus("unmounted");
  }

  return (
    <Window title="Visual Mount Escape Probe" width={300} height={180}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "10px", padding: "12px" }}>
        <Box style={{ display: "flex", gap: "8px" }}>
          <Box
            data-probe-visual-escape-start
            style={{
              padding: "4px 10px", border: "1px solid rgb(200 60 60 / 0.6)",
              borderRadius: "3px", cursor: "var(--cursor-pointer)",
              font: "14px 'VT323', monospace",
            }}
            onClick={startProbe}
          >
            <Text>Start Probe</Text>
          </Box>
          <Box
            data-probe-visual-escape-stop
            style={{
              padding: "4px 10px", border: "1px solid rgb(var(--c-fg) / 0.4)",
              borderRadius: "3px", cursor: "var(--cursor-pointer)",
              font: "14px 'VT323', monospace",
            }}
            onClick={stopProbe}
          >
            <Text>Stop</Text>
          </Box>
        </Box>
        <Text data-probe-visual-escape-status style={{ font: "13px 'VT323', monospace" }}>
          {() => status()}
        </Text>
      </Box>
    </Window>
  );
}
