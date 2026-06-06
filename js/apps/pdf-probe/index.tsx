// Functional + boundary probe for the PdfView widget (drives verify-pdfview +
// escape-e2e CRITICAL#13). PdfView is a pc-ui widget for UNPRIVILEGED apps: its
// surface is an inert controller (load/setScale/setFit/goToPage + scalar getters)
// over a pdf.js document + canvases the WIDGET renders host-side. This probe
// reads a seeded PDF's bytes via pc-os/vfs.readBytes, feeds them to load(), and
// reports that the controller is a frozen all-function facade returning only
// numbers — no host document/canvas crosses the membrane.
import { Window, Box, Button, Text, PdfView } from "pc-ui";
import type { PdfViewController } from "pc-ui";
import { createSignal } from "solid";
import { readBytes } from "pc-os/vfs";

// Seeded host-side by the e2e (welcome.pdf bytes as a data: URL note).
const PDF_PATH = "/Home/_pdfprobe.pdf";

export function App() {
  const [report, setReport] = createSignal("idle");
  let ctl: PdfViewController | null = null;

  async function loadIt(): Promise<void> {
    try {
      if (!ctl) { setReport("no controller"); return; }
      const bytes = await readBytes(PDF_PATH);
      const pages = await ctl.load(bytes);
      const frozen = Object.isFrozen(ctl);
      const allFunctions = Object.values(ctl).every((v) => typeof v === "function");
      const pagesIsNumber = typeof pages === "number";
      const text1 = await ctl.pageText(1);
      const textIsString = typeof text1 === "string";
      const thumb1 = await ctl.renderThumbnail(1);
      const ol = await ctl.outline();
      const outlineIsArray = Array.isArray(ol);
      const outline0 = ol[0] ? { label: ol[0].label.slice(0, 20), page: ol[0].page } : null;
      setReport(JSON.stringify({ pages, cur: ctl.currentPage(), scale: ctl.scale(), frozen, allFunctions, pagesIsNumber, textIsString, text1: text1.slice(0, 32), thumb1: thumb1.slice(0, 16), outlineIsArray, outlineLen: ol.length, outline0 }));
    } catch (e) {
      setReport(`ERR ${String(e)}`);
    }
  }

  function zoom(): void {
    ctl?.setScale(2);
    if (ctl) setReport(JSON.stringify({ scale: ctl.scale() }));
  }

  return (
    <Window title="PDF Probe" width={520} height={560}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ display: "flex", gap: "8px", alignItems: "center", padding: "6px", flex: "0 0 auto" }}>
          <Button variant="default" size="sm" data-pdf-load onClick={() => void loadIt()}>
            Load
          </Button>
          <Button variant="default" size="sm" data-pdf-zoom onClick={() => zoom()}>
            Zoom 2x
          </Button>
          <Button variant="default" size="sm" data-pdf-highlight onClick={() => ctl?.highlight("Viewer")}>
            Find
          </Button>
          <Button variant="default" size="sm" data-pdf-clear onClick={() => ctl?.clearHighlight()}>
            Clear
          </Button>
          <Text data-pdf-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
            {() => report()}
          </Text>
        </Box>
        <Box style={{ flex: "1 1 auto", minHeight: "0" }}>
          <PdfView textLayer controllerRef={(c) => { ctl = c; }} />
        </Box>
      </Box>
    </Window>
  );
}
