// host-socket.test.ts — the pure LAN-vs-WAN routing classifier + the byte-stream
// adapter's callback semantics. No network, no lwIP, no Wisp: leaf logic.

import { test, expect, describe } from "bun:test";
import { classifyDest, adaptByteStream, type DestClassifier } from "./host-socket.ts";

const LAN: Pick<DestClassifier, "lanNetwork" | "lanNetmask" | "gatewayIp"> = {
  lanNetwork: "10.0.2.0",
  lanNetmask: "255.255.255.0",
  gatewayIp: "10.0.2.1",
};
const records = (pairs: [string, string][] = []) =>
  ({ ...LAN, localRecords: new Map(pairs) }) satisfies DestClassifier;

describe("classifyDest", () => {
  test("a literal IP inside the LAN subnet routes on-LAN", () => {
    expect(classifyDest("10.0.2.150", records())).toEqual({ kind: "lan", ip: "10.0.2.150" });
    expect(classifyDest("10.0.2.1", records())).toEqual({ kind: "lan", ip: "10.0.2.1" });
  });

  test("loopback means this pc (the gateway), never WAN", () => {
    // Rewrite to the gateway IP — stack 127.0.0.1 black-holes once wan0 is up
    // (see host-loopback.test.ts). Guests already dial 10.0.2.1 for host services.
    expect(classifyDest("127.0.0.1", records())).toEqual({ kind: "lan", ip: "10.0.2.1" });
    expect(classifyDest("::1", records())).toEqual({ kind: "lan", ip: "10.0.2.1" });
    expect(classifyDest("localhost", records())).toEqual({ kind: "lan", ip: "10.0.2.1" });
    expect(classifyDest("LocalHost", records())).toEqual({ kind: "lan", ip: "10.0.2.1" });
  });

  test("a literal IP outside the LAN subnet routes to the uplink (as the IP)", () => {
    expect(classifyDest("93.184.216.34", records())).toEqual({
      kind: "wan",
      host: "93.184.216.34",
    });
    expect(classifyDest("10.0.3.5", records())).toEqual({ kind: "wan", host: "10.0.3.5" });
  });

  test("an unknown hostname routes to the uplink, name intact (relay resolves)", () => {
    expect(classifyDest("example.com", records())).toEqual({ kind: "wan", host: "example.com" });
    expect(classifyDest("WWW.Example.COM", records())).toEqual({
      kind: "wan",
      host: "WWW.Example.COM",
    });
  });

  test("a local DNS name resolves then classifies by the resolved IP", () => {
    const r = records([["gateway.internal", "10.0.2.1"]]);
    expect(classifyDest("gateway.internal", r)).toEqual({ kind: "lan", ip: "10.0.2.1" });
    // case-insensitive lookup
    expect(classifyDest("Gateway.Internal", r)).toEqual({ kind: "lan", ip: "10.0.2.1" });
  });

  test("a local DNS name pointing at loopback rewrites to the gateway", () => {
    const r = records([["me.local", "127.0.0.1"]]);
    expect(classifyDest("me.local", r)).toEqual({ kind: "lan", ip: "10.0.2.1" });
  });

  test("a local DNS name pointing off-LAN routes to the uplink (as the resolved IP)", () => {
    const r = records([["proxy.internal", "203.0.113.9"]]);
    expect(classifyDest("proxy.internal", r)).toEqual({ kind: "wan", host: "203.0.113.9" });
  });

  test("whitespace around the host is tolerated", () => {
    expect(classifyDest("  10.0.2.7  ", records())).toEqual({ kind: "lan", ip: "10.0.2.7" });
  });

  test("a malformed dotted quad is treated as a name, not an IP", () => {
    // 999 is out of range → not an IP → falls through to the unknown-name path.
    expect(classifyDest("10.0.2.999", records())).toEqual({ kind: "wan", host: "10.0.2.999" });
  });
});

describe("adaptByteStream", () => {
  // A minimal in-memory duplex: a readable we push chunks into + a writable
  // that collects them, mirroring stack.tcp.connect's {readable,writable}.
  function makeDuplex() {
    let ctrl: ReadableStreamDefaultController<Uint8Array>;
    const readable = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
      },
    });
    const written: Uint8Array[] = [];
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        written.push(chunk);
      },
    });
    return {
      readable,
      writable,
      written,
      push: (b: Uint8Array) => ctrl!.enqueue(b),
      end: () => ctrl!.close(),
      error: () => ctrl!.error(new Error("reset")),
    };
  }

  test("delivers inbound chunks to onData in order, then onClose(false) on EOF", async () => {
    const d = makeDuplex();
    const sock = adaptByteStream(d);
    const got: number[] = [];
    let closedError: boolean | null = null;
    sock.onData = (b) => got.push(...b);
    sock.onClose = (e) => {
      closedError = e;
    };
    d.push(new Uint8Array([1, 2, 3]));
    d.push(new Uint8Array([4, 5]));
    d.end();
    // let the pump drain
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual([1, 2, 3, 4, 5]);
    expect(closedError).toBe(false);
  });

  test("a readable error surfaces as onClose(true) (a reset)", async () => {
    const d = makeDuplex();
    const sock = adaptByteStream(d);
    let closedError: boolean | null = null;
    sock.onClose = (e) => {
      closedError = e;
    };
    d.error();
    await new Promise((r) => setTimeout(r, 20));
    expect(closedError).toBe(true);
  });

  test("send() forwards bytes to the writable", async () => {
    const d = makeDuplex();
    const sock = adaptByteStream(d);
    sock.send(new Uint8Array([9, 8, 7]));
    await new Promise((r) => setTimeout(r, 20));
    expect(d.written.length).toBe(1);
    expect([...d.written[0]]).toEqual([9, 8, 7]);
  });
});

describe("classifyDest — IPv6 (plan L8)", () => {
  const KEY = "a1b2c3d4e5f6789012345678abcdef01";
  // toLanPrefix(net-fs, KEY) → fdcb:a1a1:b2c3:d4e5::/64 (see yore6-addr tests).
  const own6 = (): DestClassifier => ({
    ...records(),
    lan6Network: Uint8Array.of(
      0xfd,
      0xcb,
      0xa1,
      0xa1,
      0xb2,
      0xc3,
      0xd4,
      0xe5,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ),
    lan6PrefixLen: 64,
  });

  test("own keyed /64 (with or without brackets) → lan6", () => {
    expect(classifyDest("fdcb:a1a1:b2c3:d4e5::42", own6())).toEqual({
      kind: "lan6",
      ip: "fdcb:a1a1:b2c3:d4e5::42",
    });
    expect(classifyDest("[fdcb:a1a1:b2c3:d4e5::42]", own6())).toEqual({
      kind: "lan6",
      ip: "fdcb:a1a1:b2c3:d4e5::42",
    });
  });

  test("legacy shared ULA fdcb:0:0:2::/64 stays on-LAN even without lan6 config", () => {
    expect(classifyDest("fdcb:0:0:2::100", records())).toEqual({
      kind: "lan6",
      ip: "fdcb:0:0:2::100",
    });
  });

  test("foreign keyed-LAN /20 and yore6 sink /48 are rejected (never loop out WAN)", () => {
    expect(classifyDest("fdcb:a1ff:eeee:dddd::1", own6()).kind).toBe("reject");
    expect(classifyDest(`fdcb:0:9:1:${KEY.slice(0, 4)}::1`, own6()).kind).toBe("reject");
    // Without own-prefix config, ANY keyed-LAN address rejects (no own /64 to match).
    expect(classifyDest("fdcb:a1a1:b2c3:d4e5::42", records()).kind).toBe("reject");
  });

  test("other v6 literals route to the uplink as literals", () => {
    expect(classifyDest("2001:db8::1", own6())).toEqual({ kind: "wan", host: "2001:db8::1" });
  });

  test("::1 stays loopback → v4 gateway", () => {
    expect(classifyDest("::1", own6())).toEqual({ kind: "lan", ip: "10.0.2.1" });
  });
});
