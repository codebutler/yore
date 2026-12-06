import { required as requiredFixtureValue } from "../../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import {
  createUplink,
  decodeFrame,
  dotted,
  encodeFrame,
  VLN,
  VLN_HDR,
  VLN_MAX_PAYLOAD,
  type UplinkRequest,
} from "./uplink.ts";

const GUEST = 0x0a00020f; // 10.0.2.15
const GPORT = 1025;

function harness() {
  const requests: UplinkRequest[] = [];
  let wakes = 0;
  const up = createUplink({ request: (r) => requests.push(r), wake: () => wakes++ });
  const drain = () => {
    const out = [];
    for (let f = up.wire.peek(); f; f = up.wire.peek()) {
      out.push(
        requiredFixtureValue(
          decodeFrame(f),
          "apps/berrrywine/worker/uplink.test.ts requires decodeFrame(f)",
        ),
      );
      up.wire.commit();
    }
    return out;
  };
  const send = (type: number, dip: number, dport: number, payload = new Uint8Array(0)) =>
    up.wire.send(encodeFrame({ type, sip: GUEST, sport: GPORT, dip, dport, payload }));
  return { up, requests, drain, send, wakes: () => wakes };
}

describe("vln/1 framing", () => {
  test("round-trips a frame", () => {
    const f = {
      type: VLN.DATA,
      sip: 1,
      sport: 2,
      dip: 0xc6120001,
      dport: 23,
      payload: Uint8Array.of(9, 8, 7),
    };
    expect(decodeFrame(encodeFrame(f))).toEqual(f);
  });

  test("rejects a foreign magic, a short header and an oversized length", () => {
    const f = encodeFrame({
      type: VLN.DATA,
      sip: 1,
      sport: 2,
      dip: 3,
      dport: 4,
      payload: new Uint8Array(4),
    });
    const foreign = f.slice();
    foreign[0] ^= 0xff;
    expect(decodeFrame(foreign)).toBeNull();
    expect(decodeFrame(f.subarray(0, VLN_HDR - 1))).toBeNull();
    const huge = f.slice();
    new DataView(huge.buffer).setUint32(24, VLN_MAX_PAYLOAD + 1, true);
    expect(decodeFrame(huge)).toBeNull();
  });
});

describe("createUplink", () => {
  test("claims every outside address and names resolve to stable synthetic ones", () => {
    const { up } = harness();
    expect(up.netUplink.routes(0x5db8d822)).toBe(true);
    const a = up.netUplink.resolve("Example.COM");
    expect(dotted(a).startsWith("198.18.")).toBe(true);
    expect(up.netUplink.resolve("example.com")).toBe(a);
    expect(up.netUplink.resolve("telnet.example")).not.toBe(a);
    expect(up.netUplink.resolve("")).toBe(0);
  });

  test("SYN opens a stream by name; the shell's answer comes back as frames", () => {
    const { up, requests, drain, send, wakes } = harness();
    const addr = up.netUplink.resolve("bbs.example");
    send(VLN.SYN, addr, 23);
    expect(requests).toEqual([{ type: "uplink-open", id: 1, host: "bbs.example", port: 23 }]);

    up.deliver({ type: "uplink-event", id: 1, kind: "open" });
    up.deliver({ type: "uplink-event", id: 1, kind: "data", bytes: Uint8Array.of(104, 105) });
    const frames = drain();
    expect(frames.map((f) => f.type)).toEqual([VLN.SYNACK, VLN.DATA]);
    // Replies travel from the far endpoint back to the guest's socket.
    expect(frames[0]).toMatchObject({ sip: addr, sport: 23, dip: GUEST, dport: GPORT });
    expect([...frames[1].payload]).toEqual([104, 105]);
    expect(wakes()).toBe(2);

    send(VLN.DATA, addr, 23, Uint8Array.of(1, 2, 3));
    expect(requests[1]).toEqual({ type: "uplink-data", id: 1, bytes: Uint8Array.of(1, 2, 3) });
  });

  test("a literal address is opened by its dotted form", () => {
    const { requests, send } = harness();
    send(VLN.SYN, 0x5db8d822, 80);
    expect(requests[0]).toMatchObject({ type: "uplink-open", host: "93.184.216.34", port: 80 });
  });

  test("large reads are split at the frame payload limit", () => {
    const { up, drain, send } = harness();
    send(VLN.SYN, 0x01020304, 80);
    up.deliver({ type: "uplink-event", id: 1, kind: "open" });
    up.deliver({
      type: "uplink-event",
      id: 1,
      kind: "data",
      bytes: new Uint8Array(VLN_MAX_PAYLOAD * 2 + 5),
    });
    const sizes = drain()
      .filter((f) => f.type === VLN.DATA)
      .map((f) => f.payload.length);
    expect(sizes).toEqual([VLN_MAX_PAYLOAD, VLN_MAX_PAYLOAD, 5]);
  });

  test("a refused connect resets the guest's socket and forgets the stream", () => {
    const { up, drain, send } = harness();
    send(VLN.SYN, 0x01020304, 23);
    up.deliver({ type: "uplink-event", id: 1, kind: "error" });
    expect(drain().map((f) => f.type)).toEqual([VLN.RST]);
    expect(up.openCount()).toBe(0);
    // Later events for it are ignored.
    up.deliver({ type: "uplink-event", id: 1, kind: "data", bytes: Uint8Array.of(1) });
    expect(drain()).toEqual([]);
  });

  test("the guest's FIN closes the stream and is answered with a FIN", () => {
    const { up, requests, drain, send } = harness();
    send(VLN.SYN, 0x01020304, 23);
    up.deliver({ type: "uplink-event", id: 1, kind: "open" });
    drain();
    send(VLN.FIN, 0x01020304, 23);
    expect(requests.at(-1)).toEqual({ type: "uplink-close", id: 1 });
    expect(drain().map((f) => f.type)).toEqual([VLN.FIN]);
    expect(up.openCount()).toBe(0);
  });

  test("the far end closing delivers a FIN", () => {
    const { up, drain, send } = harness();
    send(VLN.SYN, 0x01020304, 23);
    up.deliver({ type: "uplink-event", id: 1, kind: "open" });
    up.deliver({ type: "uplink-event", id: 1, kind: "end" });
    expect(drain().map((f) => f.type)).toEqual([VLN.SYNACK, VLN.FIN]);
  });

  test("peek leaves a frame queued until commit", () => {
    const { up, send } = harness();
    send(VLN.SYN, 0x01020304, 23);
    up.deliver({ type: "uplink-event", id: 1, kind: "open" });
    const first = up.wire.peek();
    expect(up.wire.peek()).toBe(first);
    up.wire.commit();
    expect(up.wire.peek()).toBeNull();
  });
});
