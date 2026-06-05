// Functional probe for the CodeEditor widget (NOT a shipping app — drives
// code-editor-probe-e2e). Mounts a real CodeMirror editor, then:
//   • a "Read" button reflects controller.getValue() into a Text readout, so
//     the e2e can type real keys and assert the doc text round-trips;
//   • onUserEdit increments a counter, proving the user-edit gating fires on
//     typing (and NOT on the programmatic setValue done at "Load");
//   • a "Load" button calls setValue (must NOT bump the user-edit counter);
//   • "Undo" exercises the history controller.
import { Window, Box, Button, Text, CodeEditor } from "pc-ui";
import type { CodeEditorController } from "pc-ui";
import { createSignal } from "solid";

export function App() {
  const [value, setValue] = createSignal("(unread)");
  const [edits, setEdits] = createSignal(0);
  let ctl: CodeEditorController | null = null;

  return (
    <Window title="Code Editor Probe" width={360} height={300}>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={{ display: "flex", gap: "6px", padding: "6px", flex: "0 0 auto" }}>
          <Button variant="default" size="sm" data-probe-ce-read onClick={() => setValue(ctl?.getValue() ?? "(no ctl)")}>
            Read
          </Button>
          <Button variant="default" size="sm" data-probe-ce-load onClick={() => ctl?.setValue("LOADED")}>
            Load
          </Button>
          <Button variant="default" size="sm" data-probe-ce-undo onClick={() => ctl?.undo()}>
            Undo
          </Button>
        </Box>
        <Box style={{ flex: "1 1 auto", minHeight: 0, border: "1px solid rgb(var(--c-accent) / 0.3)", margin: "0 6px" }}>
          <CodeEditor
            doc="abc"
            controllerRef={(c: CodeEditorController) => { ctl = c; }}
            onUserEdit={() => setEdits((n) => n + 1)}
          />
        </Box>
        <Box style={{ display: "flex", gap: "12px", padding: "6px", flex: "0 0 auto", font: "13px 'VT323', monospace" }}>
          <Text data-probe-ce-value>{() => `value=${value()}`}</Text>
          <Text data-probe-ce-edits>{() => `edits=${edits()}`}</Text>
        </Box>
      </Box>
    </Window>
  );
}
