// pc-os/files pickPath probe (NOT a shipping app) — see scripts/visual/file-picker-e2e.mjs.
// An "Open…" button invokes the file picker through the SES module map; the
// resolved path (or null on cancel) is reported reactively.
import { Window, Box, Button, Text } from "pc-ui";
import { createSignal } from "solid";
import { pickPath } from "pc-os/files";

export function App() {
  const [result, setResult] = createSignal("(none)");
  return (
    <Window title="Picker Probe" width={300} height={140}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "12px" }}>
        <Button
          variant="default"
          onClick={async () => {
            const p = await pickPath({ title: "Open", start: "/Home" });
            setResult(p === null ? "null" : p);
          }}
        >
          Open…
        </Button>
        <Text style={{ fontFamily: "'VT323', monospace" }}>{() => `picked: ${result()}`}</Text>
      </Box>
    </Window>
  );
}
