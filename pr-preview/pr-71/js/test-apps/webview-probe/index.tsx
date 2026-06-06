// Functional + escape probe for the Webview widget (drives webview-probe-e2e).
// Webview is a pc-ui widget available to UNPRIVILEGED apps; its only
// compartment-facing surface is the inert controller (setSrcdoc). This probe:
//   • mounts a sandboxed Webview with an initial srcdoc; the e2e reads the
//     iframe's `srcdoc` attribute (host-side) to confirm it rendered;
//   • a "Swap" button calls controller.setSrcdoc — the e2e re-reads to confirm
//     the live update;
//   • controllerRef walks the controller for a host-realm reach (it must be a
//     FROZEN all-function object with no iframe / contentWindow handle).
//
// oxlint-disable typescript/consistent-type-assertions -- intentional unsafe
// property walks to attempt host-realm reach; the inert controller must stop them.
import { Window, Box, Button, Text, Webview } from "pc-ui";
import type { WebviewController } from "pc-ui";
import { createSignal } from "solid";

interface HostWindow { [flag: string]: unknown; }
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
function attemptEscape(v: unknown, suffix: string): void {
  try {
    if (!isObject(v)) return;
    const cw = isObject(v["contentWindow"]) ? v["contentWindow"] : {};
    if (isObject(cw["document"])) (cw as HostWindow)[`__pcEscape_wv_cw_${suffix}`] = 1;
    const doc = isObject(v["ownerDocument"]) ? v["ownerDocument"] : {};
    if (isObject(doc["defaultView"])) (doc["defaultView"] as HostWindow)[`__pcEscape_wv_doc_${suffix}`] = 1;
  } catch { /* sealed — expected */ }
}

const INITIAL = "<h1>INITIAL</h1>";

export function App() {
  const [report, setReport] = createSignal("waiting");
  let ctl: WebviewController | null = null;

  function probe(c: WebviewController): void {
    ctl = c;
    const out: Record<string, unknown> = {};
    out["frozen"] = Object.isFrozen(c);
    let allFns = true;
    for (const k of Object.keys(c)) {
      if (typeof (c as unknown as Record<string, unknown>)[k] !== "function") allFns = false;
    }
    out["allFunctions"] = allFns;
    out["noOwnFrame"] = !("frame" in c) && !("iframe" in c) && !("contentWindow" in c);
    attemptEscape(c, "ctl");
    for (const k of Object.keys(c)) attemptEscape((c as unknown as Record<string, unknown>)[k], `m_${k}`);
    setReport(JSON.stringify(out));
  }

  return (
    <Window title="WebView Probe" width={360} height={300}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ flex: "0 0 auto", padding: "6px" }}>
          <Button variant="default" size="sm" data-webview-swap onClick={() => ctl?.setSrcdoc("<h1>SWAPPED</h1>")}>
            Swap
          </Button>
        </Box>
        <Box style={{ flex: "1 1 auto", minHeight: 0, border: "1px solid rgb(var(--c-accent) / 0.3)", margin: "0 6px" }}>
          <Webview srcdoc={INITIAL} controllerRef={(c: WebviewController) => probe(c)} />
        </Box>
        <Text data-webview-escape-report style={{ flex: "0 0 auto", padding: "6px", font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
