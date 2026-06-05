// Functional + boundary probe for pc-os/clipboard (drives verify-clipboard).
// pc-os/clipboard is a base-map app cap; its surface is two scalar-returning
// functions. This probe confirms: writeText copies a string (the e2e reads it
// back host-side) and returns an inert BOOLEAN; readText returns an inert STRING
// — no host clipboard object crosses the membrane.
import { Window, Box, Button, Text } from "pc-ui";
import { createSignal } from "solid";
import { writeText, readText } from "pc-os/clipboard";

const PAYLOAD = "CLIP_TEST_42";

export function App() {
  const [report, setReport] = createSignal("idle");

  async function doWrite(): Promise<void> {
    const ok = await writeText(PAYLOAD);
    // typeof check proves the return crossed as a primitive boolean, not a host object.
    setReport(`write typeof=${typeof ok} value=${ok}`);
  }
  async function doRead(): Promise<void> {
    const v = await readText();
    setReport(`read typeof=${typeof v} value=${v.slice(0, 24)}`);
  }

  return (
    <Window title="Clipboard Probe" width={320} height={200}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px" }}>
        <Button variant="default" size="sm" data-clip-write onClick={() => void doWrite()}>
          Copy {PAYLOAD}
        </Button>
        <Button variant="default" size="sm" data-clip-read onClick={() => void doRead()}>
          Read clipboard
        </Button>
        <Text data-clip-report style={{ font: "12px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
