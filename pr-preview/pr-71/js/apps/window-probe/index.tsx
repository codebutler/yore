// Playwright probe app for Window modal-scrim blocking + dragAnywhere
// (driven by scripts/visual/window-e2e.mjs). Pure pc-ui (DOM-ban lint covers
// this dir) — the windows are realized host-side by the renderer; this only
// emits the inert spec.
//
// Layout: a base window with a clickable marker Box, and a MODAL SHEET over it
// (sheet → its parent is blocked by the scrim). Each marker focuses itself
// onClick so the e2e can read shadowRoot.activeElement: a click that reaches a
// window focuses its marker; a click swallowed by the modal scrim does not.
import { AppRoot, Window, Box, type BoxController } from "pc-ui";

export function App() {
  let baseMarker: BoxController | undefined;
  let sheetMarker: BoxController | undefined;

  const marker = (cls: string, ref: (c: BoxController) => void, onClick: () => void) => (
    <Box
      class={cls}
      tabIndex={-1}
      controllerRef={ref}
      onClick={onClick}
      style={{ width: "120px", height: "40px", background: "rgb(var(--c-accent) / 0.3)" }}
    >
      click me
    </Box>
  );

  return (
    <AppRoot id="window-probe">
      <Window title="Base" instanceKey="probe-base" width={300} height={200} center>
        {marker(
          "probe-base-marker",
          (c: BoxController) => (baseMarker = c),
          () => baseMarker?.focus(),
        )}
      </Window>
      <Window
        title="Sheet"
        instanceKey="probe-sheet"
        width={200}
        height={120}
        sheet={{ instanceKey: "probe-base" }}
        style={{ left: "40px", top: "40px" }}
      >
        {marker(
          "probe-sheet-marker",
          (c: BoxController) => (sheetMarker = c),
          () => sheetMarker?.focus(),
        )}
      </Window>
    </AppRoot>
  );
}
