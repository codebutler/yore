// pc-os/dialog probe (NOT a shipping app) — see scripts/visual/dialog-e2e.mjs.
// Three buttons open the system dialogs through the SES module map; the result
// (resolved promise value) is reported reactively. Proves the imperative dialog
// facade works end-to-end across the membrane: modal Window + button/Enter/Esc
// resolution.
import { Window, Box, Button, Text } from "pc-ui";
import { createSignal } from "solid";
import { alertDialog, confirmDialog, promptDialog } from "pc-os/dialog";

export function App() {
  const [result, setResult] = createSignal("(none)");
  return (
    <Window title="Dialog Probe" width={300} height={220}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "12px" }}>
        <Button
          variant="default"
          onClick={async () => {
            const ok = await confirmDialog("Proceed with the operation?", { title: "Confirm" });
            setResult(`confirm=${ok}`);
          }}
        >
          Confirm
        </Button>
        <Button
          variant="default"
          onClick={async () => {
            const name = await promptDialog("Enter a name:", { defaultValue: "untitled" });
            setResult(`prompt=${name === null ? "null" : JSON.stringify(name)}`);
          }}
        >
          Prompt
        </Button>
        <Button
          variant="default"
          onClick={async () => {
            await alertDialog("Operation complete.", { title: "Done" });
            setResult("alerted");
          }}
        >
          Alert
        </Button>
        <Text style={{ fontFamily: "'VT323', monospace" }}>{() => `result: ${result()}`}</Text>
      </Box>
    </Window>
  );
}
