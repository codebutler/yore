// Functional + boundary probe for pc-os/icons (drives verify-icons). Confirms
// the compartment can read the manifest host-side + that it crosses as inert
// structured data (a plain object whose values are string arrays — no host
// object / function leaks across the membrane).
import { Window, Box, Button, Text } from "pc-ui";
import { createSignal } from "solid";
import { manifest } from "pc-os/icons";

export function App() {
  const [report, setReport] = createSignal("idle");

  async function probe(): Promise<void> {
    const m = await manifest();
    const sets = Object.keys(m);
    const px = m["pixelarticons"];
    const allArraysOfStrings = sets.every((k) => Array.isArray(m[k]) && m[k].every((v) => typeof v === "string"));
    // no function anywhere on the returned object (inert structured data)
    const noFns = sets.every((k) => typeof (m[k]) !== "function") && typeof m !== "function";
    setReport(JSON.stringify({ setCount: sets.length, pxIsArray: Array.isArray(px), pxLen: px?.length ?? 0, pxFirst: px?.[0] ?? "", allArraysOfStrings, noFns }));
  }

  return (
    <Window title="Icons Probe" width={360} height={200}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px" }}>
        <Button variant="default" size="sm" data-icons-probe onClick={() => void probe()}>Read manifest</Button>
        <Text data-icons-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>{() => report()}</Text>
      </Box>
    </Window>
  );
}
