// Playwright probe: a dragAnywhere + noTitlebar window (driven by
// scripts/visual/window-e2e.mjs). The window has NO titlebar, so the ONLY drag
// surface is the frame itself — proving the dragAnywhere wiring (data-wm-drag
// stamped on the frame) actually moves the window from a body drag. An input
// inside it must STILL be usable (the WM drag handler excludes interactive
// children), so a drag started on the input does not move the window.
//
// Also exercises Window.onGeometryChange (P2): a body drag commits geometry and
// the latest {x,y,w,h} is mirrored into a [data-geo-out] readout (a reactive Text
// CHILD — function attrs aren't reactive), so the e2e can assert the app was
// notified. That callback is the realm-safe seam an app persists geometry from.
import { Window, Box, Text, Input } from "pc-ui";
import type { WindowGeometry } from "pc-ui";
import { createSignal } from "solid";

export function App() {
  const [geo, setGeo] = createSignal<WindowGeometry | null>(null);
  return (
    <Window
      title="Drag"
      width={260}
      height={160}
      noTitlebar
      dragAnywhere
      center
      onGeometryChange={(g: WindowGeometry) => setGeo(g)}
    >
      <Box class="drag-body" style={{ width: "100%", height: "60px" }}>
        drag here
      </Box>
      <Box data-geo-out="">
        <Text>{() => { const g = geo(); return g ? JSON.stringify(g) : ""; }}</Text>
      </Box>
      <Input class="drag-input" placeholder="type here" />
    </Window>
  );
}
