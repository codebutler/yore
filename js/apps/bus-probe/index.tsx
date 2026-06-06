// Live cross-compartment check for pc-os/bus: a compartment imports the bus and
// exercises signals (on/emit + unsubscribe), a property (immediate bootstrap fire
// + change + no-op + unsubscribe), the inert clone (a mutated original doesn't
// change what a subscriber received), and the non-cloneable rejection. Confirms
// the host broker delivers to compartment handlers in the real SES runtime (bun
// covers the logic; this proves the module-map wiring + handler-invocation path).
import { Window, Box, Text } from "pc-ui";
import { on, emit, property } from "pc-os/bus";
import { createSignal } from "solid";

export function App() {
  const [report, setReport] = createSignal("running");

  const sigSeen: unknown[] = [];
  const off = on("cb.busprobe.sig", (p) => sigSeen.push(p));
  emit("cb.busprobe.sig", { v: 1 });
  emit("cb.busprobe.sig", { v: 2 });
  off();
  emit("cb.busprobe.sig", { v: 3 }); // after unsubscribe → not seen

  const prop = property("cb.busprobe.prop", "idle");
  const propLog: unknown[] = [];
  const offP = prop.on((next) => propLog.push(next));
  prop.set("running");
  prop.set("running"); // unchanged → no re-fire
  offP();
  prop.set("done"); // after unsubscribe → not seen

  // Inert clone: a fresh copy crosses, so mutating the original is invisible.
  const sent = { x: 1 };
  let recv: unknown;
  const off2 = on("cb.busprobe.clone", (p) => { recv = p; });
  emit("cb.busprobe.clone", sent);
  sent.x = 99;
  const cloneInert = recv !== sent && JSON.stringify(recv) === JSON.stringify({ x: 1 });
  off2();

  // A non-cloneable payload (function) is rejected at emit.
  let fnRejected = false;
  try { emit("cb.busprobe.fn", () => 1); } catch { fnRejected = true; }

  setReport(JSON.stringify({ sigCount: sigSeen.length, propLog, cloneInert, fnRejected }));

  return (
    <Window title="Bus Probe" width={340} height={110} singleton>
      <Box style={{ padding: "8px" }}>
        <Text data-bus-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
