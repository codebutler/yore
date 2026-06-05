// Functional + escape probe for the RichTextEditor widget (drives the
// rich-text escape check). RichTextEditor is a pc-ui widget for unprivileged
// apps; its only compartment-facing surface is the inert controller. This probe:
//   • mounts an editor with initial HTML; a "Bold" button (mousedown→preventDefault
//     to keep the selection, like a real toolbar) calls controller.exec("bold");
//     the e2e selects-all + clicks Bold + reads getHtml() to confirm the live edit;
//   • controllerRef walks the controller for a host-realm reach — it must be a
//     FROZEN all-function object whose returns are scalars, with no editable
//     element / ownerDocument handle.
//
// oxlint-disable typescript/consistent-type-assertions -- intentional unsafe
// property walks to attempt host-realm reach; the inert controller must stop them.
import { Window, Box, Button, Text, RichTextEditor } from "pc-ui";
import type { RichTextController } from "pc-ui";
import { createSignal } from "solid";

interface HostWindow { [flag: string]: unknown; }
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
function attemptEscape(v: unknown, suffix: string): void {
  try {
    if (!isObject(v)) return;
    const od = isObject(v["ownerDocument"]) ? v["ownerDocument"] : {};
    if (isObject(od["defaultView"])) (od["defaultView"] as HostWindow)[`__pcEscape_rt_od_${suffix}`] = 1;
    const el = isObject(v["el"]) ? v["el"] : isObject(v["element"]) ? v["element"] : {};
    if (isObject(el["ownerDocument"])) (el as HostWindow)[`__pcEscape_rt_el_${suffix}`] = 1;
  } catch { /* sealed — expected */ }
}

export function App() {
  const [report, setReport] = createSignal("waiting");
  let ctl: RichTextController | null = null;

  function probe(c: RichTextController): void {
    ctl = c;
    const out: Record<string, unknown> = {};
    out["frozen"] = Object.isFrozen(c);
    let allFns = true;
    for (const k of Object.keys(c)) {
      if (typeof (c as unknown as Record<string, unknown>)[k] !== "function") allFns = false;
    }
    out["allFunctions"] = allFns;
    out["getHtmlIsString"] = typeof c.getHtml() === "string";
    out["queryIsBool"] = typeof c.queryState("bold") === "boolean";
    out["noElHandle"] = !("el" in c) && !("element" in c) && !("node" in c);
    attemptEscape(c, "ctl");
    setReport(JSON.stringify(out));
  }

  return (
    <Window title="RichText Probe" width={380} height={300}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ flex: "0 0 auto", padding: "6px" }}>
          <Button variant="default" size="sm" data-rt-bold onPointerDown={(e: MouseEvent) => e.preventDefault()} onClick={() => ctl?.exec("bold")}>
            Bold
          </Button>
        </Box>
        <Box style={{ flex: "1 1 auto", minHeight: 0, border: "1px solid rgb(var(--c-accent) / 0.3)", margin: "0 6px" }}>
          <RichTextEditor html="<p>hello world</p>" controllerRef={(c: RichTextController) => probe(c)} />
        </Box>
        <Text data-rt-report style={{ flex: "0 0 auto", padding: "6px", font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
