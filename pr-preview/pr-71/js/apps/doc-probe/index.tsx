// Visual + e2e probe for the document-window titlebar seams (Phase 4, slice 1a).
// NOT a shipping app — it exercises Window's `document` config in isolation:
//   • file-icon | non-uppercased filename | chevron click zone
//   • a REACTIVE label accessor (rename retitles in place)
//   • a REACTIVE dirty flag → the red [data-dirty] close-button tint
//   • onTitleClick / onTitleDoubleClick (logged so the e2e can assert they fire)
// Driven by scripts/visual/docwindow-e2e.mjs. The body buttons flip the signals
// so the e2e can capture clean → dirty → renamed deterministically.
import { Window, Box, Button } from "pc-ui";
import { createSignal } from "solid";

export function App() {
  const [name, setName] = createSignal("My Notes.txt");
  const [dirty, setDirty] = createSignal(false);
  return (
    <Window
      title="DocProbe"
      width={360}
      height={200}
      center
      document={{ fileIcon: "file-text" }}
      label={() => name()}
      dirty={() => dirty()}
      onTitleClick={() => console.log("titleClick")}
      onTitleDoubleClick={() => console.log("titleDoubleClick")}
    >
      <Box style={{ padding: "12px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <Button onClick={() => setDirty((d: boolean) => !d)}>toggle dirty</Button>
        <Button onClick={() => setName("Renamed Report.txt")}>rename file</Button>
      </Box>
    </Window>
  );
}
