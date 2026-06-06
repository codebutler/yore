// SES escape + functional probe for pc-os/network (run under ?mocknet=1 so
// ensureOnline resolves without real relays). Asserts the room facade is INERT —
// getPeers() is a string array (never RTCPeerConnections), send/recv are
// functions, SELF is a symbol — and, NON-VACUOUSLY, that a SELF-loopback
// send→recv roundtrip delivers the (inert-cloned) payload back to this peer's
// own handler with peerId === SELF. Real multi-peer exchange is verified on the
// PR preview; this proves the inert boundary + the local message path headless.
import { Window, Box, Text } from "pc-ui";
import { ensureOnline, getState, joinRoom, SELF } from "pc-os/network";
import { timeout } from "pc-os/time";
import { createSignal } from "solid";

export function App() {
  const [report, setReport] = createSignal("running");
  void (async () => {
    let online = false;
    let peersIsArray = false;
    let peersAllStrings = false;
    let sendIsFn = false;
    let recvIsFn = false;
    let selfIsSymbol = false;
    let loopbackOk = false;
    let loopbackPeerSelf = false;
    let leaveOk = false;
    let err = "";
    try {
      selfIsSymbol = typeof SELF === "symbol";
      await ensureOnline();
      online = getState() === "online";

      const room = joinRoom("network-escape-probe-room");
      const peers = room.getPeers();
      peersIsArray = Array.isArray(peers);
      peersAllStrings = peers.every((p) => typeof p === "string"); // no RTCPeerConnection leaked

      const action = room.makeAction("msg");
      sendIsFn = typeof action.send === "function";
      recvIsFn = typeof action.recv === "function";

      // SELF loopback — a real send→recv roundtrip with no relays.
      const got = await new Promise<{ data: unknown; peerId: unknown } | null>((resolve) => {
        let done = false;
        const finish = (v: { data: unknown; peerId: unknown } | null): void => { if (!done) { done = true; resolve(v); } };
        action.recv((data, peerId) => finish({ data, peerId }));
        action.send({ hello: "world", n: 42 }, SELF);
        timeout(2000, () => finish(null)); // safety net (no setTimeout in a compartment)
      });
      loopbackOk = !!got && JSON.stringify(got.data) === JSON.stringify({ hello: "world", n: 42 });
      loopbackPeerSelf = !!got && got.peerId === SELF;

      room.leave();
      leaveOk = true;
    } catch (e) {
      err = String(e).slice(0, 80);
    }
    setReport(JSON.stringify({ online, peersIsArray, peersAllStrings, sendIsFn, recvIsFn, selfIsSymbol, loopbackOk, loopbackPeerSelf, leaveOk, err }));
  })();

  return (
    <Window title="Network Escape Probe" width={360} height={120} singleton>
      <Box style={{ padding: "8px", fontSize: "12px" }}>
        <Text data-network-report style={{ font: "11px 'VT323', monospace", wordBreak: "break-all" }}>
          {() => report()}
        </Text>
      </Box>
    </Window>
  );
}
