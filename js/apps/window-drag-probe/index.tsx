// Playwright probe: a dragAnywhere + noTitlebar window (driven by
// scripts/visual/window-e2e.mjs). The window has NO titlebar, so the ONLY drag
// surface is the frame itself — proving the dragAnywhere wiring (data-wm-drag
// stamped on the frame) actually moves the window from a body drag. An input
// inside it must STILL be usable (the WM drag handler excludes interactive
// children), so a drag started on the input does not move the window.
import { Window, Box, Input } from "pc-ui";

export function App() {
  return (
    <Window title="Drag" width={260} height={160} noTitlebar dragAnywhere center>
      <Box class="drag-body" style={{ width: "100%", height: "60px" }}>
        drag here
      </Box>
      <Input class="drag-input" placeholder="type here" />
    </Window>
  );
}
