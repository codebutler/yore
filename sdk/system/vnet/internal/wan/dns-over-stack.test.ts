import { requiredProperty as requiredFixtureProperty } from "../../../../std/testing/required.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
// dns-over-stack.test.ts — the DNS-over-TCP framing the gateway forwarder uses
// now that DNS egresses THROUGH the stack (sdk/system/vnet.ts dnsQueryOverStack →
// hostConnect → wan0), replacing the removed WanHandle.queryTcp. Driven with a
// fake HostSocket so the framing/accumulation is covered headless; the real
// stack egress is proven in ./integration.test.ts. Ports the coverage the old
// wan.test.ts "queryTcp frames DNS-over-TCP" case gave.

import { test, expect } from "bun:test";
import { dnsQueryOverStack } from "../../../vnet.ts";
import type { HostSocket } from "../host-socket.ts";

/** A controllable fake HostSocket + the connect fn that hands it out. */
function fakeConnect() {
  let sock!: HostSocket & { sent: Uint8Array[]; closed: boolean };
  let host = "";
  let port = 0;
  const connect = (h: string, p: number) => {
    return fixturePromise(() => {
      host = h;
      port = p;
      sock = {
        sent: [],
        closed: false,
        onData: null,
        onClose: null,
        send(b: Uint8Array) {
          this.sent.push(b);
        },
        close() {
          this.closed = true;
        },
      };
      return sock;
    });
  };
  return { connect, socket: () => sock, dest: () => ({ host, port }) };
}

test("frames the query length-prefixed and connects to the upstream resolver:53", async () => {
  const f = fakeConnect();
  const p = dnsQueryOverStack("example.com", 5000, f.connect);
  await Promise.resolve(); // let connect() resolve

  expect(f.dest()).toEqual({ host: "1.1.1.1", port: 53 });
  const sent = f.socket().sent[0];
  // 2-byte big-endian length prefix, then the raw query.
  const len = (sent[0] << 8) | sent[1];
  expect(len).toBe(sent.length - 2);
  expect(len).toBeGreaterThan(0);

  // Reply arrives length-prefixed, split across two chunks (prefix must be
  // reassembled, then stripped). Body = a minimal A-record-ish payload.
  const body = [0x12, 0x34, 0x81, 0x80, 0x00, 0x01];
  requiredFixtureProperty(f.socket(), "onData", "Missing test capability: onData").onData(
    new Uint8Array([0x00, body.length, body[0]]),
  ); // len + first byte
  requiredFixtureProperty(f.socket(), "onData", "Missing test capability: onData").onData(
    new Uint8Array(body.slice(1)),
  ); // the rest
  const got = await p;
  expect([...(got ?? [])]).toEqual(body); // prefix stripped
  expect(f.socket().closed).toBe(true); // one-shot: closed after the reply
});

test("resolves null when the socket closes before a full reply", async () => {
  const f = fakeConnect();
  const p = dnsQueryOverStack("example.com", 5000, f.connect);
  await Promise.resolve();
  requiredFixtureProperty(f.socket(), "onClose", "Missing test capability: onClose").onClose(true); // reset before any data
  expect(await p).toBe(null);
});

test("resolves null when connect rejects (network down / no uplink)", async () => {
  const p = dnsQueryOverStack("example.com", 5000, () => {
    return fixturePromise(() => {
      throw new Error("vnet: no internet uplink");
    });
  });
  expect(await p).toBe(null);
});
