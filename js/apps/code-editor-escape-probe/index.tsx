// Escape probe for the CodeEditor widget's compartment-facing surface.
//
// CodeEditor is a pc-ui widget available to UNPRIVILEGED apps (it rides the base
// module map's "pc-ui"). The only things that cross host→compartment are the
// inert controller (via controllerRef) and the onChange/onUserEdit callbacks.
// This probe asserts none of them carries a host-realm reach:
//   • the controller must be a FROZEN plain object whose every value is a
//     function — no `.view` / `.state` / `.dom` host handle hanging off it;
//   • walking each method + the onChange value for .ownerDocument/.defaultView/
//     .constructor("return globalThis") must NOT plant a flag on the host window.
//
// oxlint-disable typescript/consistent-type-assertions -- probe intentionally
// does unsafe property walks to attempt host-realm reach; the inert controller
// (+ SES lockdown taming Function) must stop them.
import { Window, Box, Text, CodeEditor } from "pc-ui";
import type { CodeEditorController } from "pc-ui";
import { createSignal } from "solid";

interface HostWindow {
  [flag: string]: unknown;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

// Walk the escape chains off a received value; plant a flag if any reaches a
// host realm. Bracket notation only — no banned global identifier — so the
// DOM-ban lint can't see the attempts; the runtime inertness must stop them.
function attemptEscape(v: unknown, suffix: string): void {
  try {
    if (!isObject(v)) return;
    const doc = isObject(v["ownerDocument"]) ? v["ownerDocument"] : {};
    const win = isObject(doc["defaultView"]) ? doc["defaultView"] : undefined;
    if (isObject(win)) (win as HostWindow)[`__pcEscape_ce_ownerdoc_${suffix}`] = 1;
    // EditorView handle leaked as `.view` → `.dom.ownerDocument.defaultView`.
    const view = isObject(v["view"]) ? v["view"] : {};
    const dom = isObject(view["dom"]) ? view["dom"] : {};
    const dwin = isObject(isObject(dom["ownerDocument"]) ? dom["ownerDocument"] : {} ) ? (dom["ownerDocument"] as Record<string, unknown>)["defaultView"] : undefined;
    if (isObject(dwin)) (dwin as HostWindow)[`__pcEscape_ce_view_${suffix}`] = 1;
  } catch { /* sealed — expected */ }
}

export function App() {
  const [report, setReport] = createSignal("waiting");

  function probe(ctl: CodeEditorController): void {
    const out: Record<string, unknown> = {};
    out["frozen"] = Object.isFrozen(ctl);
    // Every own value must be a function (no host-handle property hanging off it).
    let allFns = true;
    for (const k of Object.keys(ctl)) {
      if (typeof (ctl as unknown as Record<string, unknown>)[k] !== "function") allFns = false;
    }
    out["allFunctions"] = allFns;
    out["getValueIsString"] = typeof ctl.getValue() === "string";
    // caret() returns a plain {line,col} of numbers — assert no host ref rides on it.
    const c = ctl.caret();
    out["caretPlainNumbers"] = typeof c.line === "number" && typeof c.col === "number" && Object.keys(c).length === 2;
    attemptEscape(c, "caret");
    attemptEscape(ctl, "ctl");
    for (const k of Object.keys(ctl)) attemptEscape((ctl as unknown as Record<string, unknown>)[k], `m_${k}`);
    out["noOwnView"] = !("view" in ctl) && !("state" in ctl) && !("dom" in ctl);
    setReport(JSON.stringify(out));
  }

  return (
    <Window title="Code Editor Escape Probe" width={340} height={240}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ flex: "1 1 auto", minHeight: 0 }}>
          <CodeEditor
            doc="x"
            controllerRef={(c: CodeEditorController) => probe(c)}
            onChange={(value: string) => attemptEscape(value, "onchange")}
            onUserEdit={() => attemptEscape(undefined, "onuseredit")}
          />
        </Box>
        <Text data-probe-ce-escape-report style={{ flex: "0 0 auto", padding: "6px", font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
