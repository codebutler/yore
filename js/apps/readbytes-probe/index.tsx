// Functional + boundary probe for pc-os/vfs.readBytes (drives verify-readbytes).
// readBytes is the binary-read seam: an app obtains a file's raw bytes as an
// inert Uint8Array and forwards them to a host-realm widget (PdfView, image
// decoders) — so the widget never bakes in VFS I/O. This probe writes a known
// note, reads its bytes back, and confirms the value crossed the membrane as a
// genuine Uint8Array of plain numbers (a shared intrinsic — no host object, no
// realm-escape handle).
import { Window, Box, Button, Text } from "pc-ui";
import { createSignal } from "solid";
import { write, readBytes } from "pc-os/vfs";

// 24 ASCII bytes; first byte 'P' = 80.
const PAYLOAD = "PDFBYTES_TEST_0123456789";
const PROBE_PATH = "/Home/_readbytes_probe.txt";

export function App() {
  const [report, setReport] = createSignal("idle");

  async function run(): Promise<void> {
    try {
      await write(PROBE_PATH, { type: "note", body: PAYLOAD });
      const bytes = await readBytes(PROBE_PATH);
      const isU8 = bytes instanceof Uint8Array;
      const first = bytes[0];
      // typeof first === "number" + instanceof Uint8Array proves the crossed
      // value is structured data on the shared intrinsic, not a host object.
      setReport(`u8=${isU8} len=${bytes.length} first=${first} typeofFirst=${typeof first}`);
    } catch (e) {
      setReport(`ERR ${String(e)}`);
    }
  }

  return (
    <Window title="ReadBytes Probe" width={360} height={200}>
      <Box style={{ display: "flex", flexDirection: "column", gap: "8px", padding: "10px" }}>
        <Button variant="default" size="sm" data-rb-run onClick={() => void run()}>
          Write + readBytes
        </Button>
        <Text data-rb-report style={{ font: "12px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
