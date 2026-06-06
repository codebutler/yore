// Live + SES check for the windowed-Canvas CanvasController (paint surface).
// Exercises the full imperative pipeline against the real host <canvas>:
// clear → stampLine → pickColorAt → snapshot → clear → restore → floodFill →
// toDataURL → drawImageURL. Asserts the projection is INERT — the controller has
// no `.canvas`, snapshot() is a number, pickColorAt()/toDataURL() are strings —
// so no host canvas/ImageData/Image crosses into the compartment. NON-VACUOUS:
// the colours read back match what was drawn, and undo restores the prior bitmap.
import { Window, Box, Text, Canvas } from "pc-ui";
import type { CanvasController } from "pc-ui";
import { createSignal } from "solid";

export function App() {
  const [report, setReport] = createSignal("running");

  const run = (c: CanvasController): void => {
    void (async () => {
      let sizeOk = false;
      let drewRed = false;
      let snapIsNumber = false;
      let clearedBlue = false;
      let restoredRed = false;
      let filledGreen = false;
      let pngOk = false;
      let noCanvasProp = false;
      let imgLoaded = false;
      let err = "";
      try {
        const s = c.size();
        sizeOk = s.w === 64 && s.h === 64;
        noCanvasProp = !("canvas" in c);

        c.clear("#ffffff");
        c.stampLine(2, 2, 20, 2, "#ff0000", 3);
        drewRed = c.pickColorAt(2, 2) === "#ff0000";

        const snap = c.snapshot();
        snapIsNumber = typeof snap === "number";

        c.clear("#0000ff");
        clearedBlue = c.pickColorAt(2, 2) === "#0000ff";

        c.restore(snap);
        restoredRed = c.pickColorAt(2, 2) === "#ff0000";

        // Flood the (still-white) lower area green, then read it back.
        c.floodFill(40, 40, "#00ff00");
        filledGreen = c.pickColorAt(40, 40) === "#00ff00";

        const url = c.toDataURL();
        pngOk = typeof url === "string" && url.startsWith("data:image/png");

        // Image-load roundtrip with a guaranteed-valid URL (the canvas's own PNG).
        await c.drawImageURL(url, 0, 0);
        imgLoaded = true;

        c.releaseSnapshot(snap);
      } catch (e) {
        err = String(e).slice(0, 80);
      }
      setReport(JSON.stringify({ sizeOk, drewRed, snapIsNumber, clearedBlue, restoredRed, filledGreen, pngOk, noCanvasProp, imgLoaded, err }));
    })();
  };

  return (
    <Window title="Paint Canvas Probe" width={220} height={160} singleton>
      <Box style={{ padding: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
        <Canvas width={64} height={64} style={{ width: "64px", height: "64px", border: "1px solid rgb(var(--c-accent) / 0.4)" }} canvasRef={run} />
        <Text data-paintcanvas-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
