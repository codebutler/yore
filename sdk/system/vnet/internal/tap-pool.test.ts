import { required } from "../../../std/testing/required.ts";
import { loadTcpipTestModule, type TcpipTestModule } from "./tcpip-test.ts";
// Regression tests for the tap-pool design (sdk/system/vnet/internal/tap-pool.js) against the
// REAL tcpip.js lwIP stack — including the lwIP-corruption regression that
// motivated it: `stack.interfaces.remove(bridge)` exhausts the MEMP_SYS_TIMEOUT
// pool, after which the FIRST inbound TCP SYN traps the wasm ("sys_timeout:
// timeout != NULL, pool MEMP_SYS_TIMEOUT is empty"). The frames below are the
// EXACT bytes captured from a real Buildroot guest in v86 whose connections
// died on the old rebuild-the-bridge design (issue #275's latent bug).
import { test, expect, describe, beforeAll } from "bun:test";
import { makeSlot } from "./tap-pool.ts";

const hex = (s: string) => {
  const bytes = s.match(/../g);
  if (!bytes) throw new Error("Expected hexadecimal fixture bytes");
  return Uint8Array.from(bytes.map((b) => parseInt(b, 16)));
};
// ARP who-has 10.0.2.1 from the guest (also teaches the bridge the guest MAC).
const ARP_REQ = hex(
  "ffffffffffff00221538b03d08060001080006040001" +
    "00221538b03d" +
    "0a000264" +
    "000000000000" +
    "0a000201",
);
// Linux TCP SYN 10.0.2.100:46040 → 10.0.2.1:1024 (MSS/SACK/TS/WS options).
const SYN = hex(
  "525400cb000100221538b03d08004500003c0b504000400617080a0002640a000201" +
    "b3d8040013095ccf00000000a002faf0d6610000020405b40402080a522ee46c0000000001030304",
);

let createStack: TcpipTestModule["createStack"];
beforeAll(async () => {
  ({ createStack } = await loadTcpipTestModule());
});

/** Fake guest side of a slot lease: inject frames, collect replies. */
function makeGuest() {
  let push: ReadableStreamDefaultController<Uint8Array> | undefined;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      push = c;
    },
  });
  const got: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({
    write(f) {
      got.push(f);
    },
  });
  return {
    stream: { readable, writable },
    inject: (f: Uint8Array) => {
      required(push, "Guest stream starts synchronously").enqueue(f);
    },
    got,
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isSynAck = (f: Uint8Array) =>
  f.length > 47 && f[12] === 0x08 && f[13] === 0x00 && f[23] === 6 && (f[47] & 0x12) === 0x12;

/** Gateway-shaped rig: pool taps bridged once, TCP listener on 1024. */
async function makeRig(poolSize = 2) {
  const stack = await createStack();
  const slots = [];
  for (let i = 0; i < poolSize; i++) {
    const tap = await stack.interfaces.createTap({
      mac: `52:54:00:cb:02:${String(i + 1).padStart(2, "0")}`,
    });
    slots.push(makeSlot(tap));
  }
  await stack.interfaces.createBridge({
    ports: slots.map((s) => s.tap),
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  const listener = await stack.tcp.listen({ port: 1024 });
  // The fixture pump runs independently; unhandled failures still fail the test.
  void (async () => {
    for await (const _conn of listener) {
      // handshake never completes (we don't ACK) — accept loop just drains
    }
  })();
  return { stack, slots };
}

describe("tap pool over the real stack", () => {
  test("a real Linux SYN gets a SYN-ACK through a leased slot", async () => {
    const { slots } = await makeRig();
    const guest = makeGuest();
    slots[0].lease(guest.stream);
    guest.inject(ARP_REQ);
    await sleep(150);
    guest.inject(SYN);
    await sleep(400);
    // ARP reply + SYN-ACK
    expect(guest.got.length).toBeGreaterThanOrEqual(2);
    expect(guest.got.some(isSynAck)).toBe(true);
  });

  test("slot reuse: release, lease a second guest, TCP still works", async () => {
    const { slots } = await makeRig();
    const g1 = makeGuest();
    const release = slots[0].lease(g1.stream);
    g1.inject(ARP_REQ);
    await sleep(120);
    expect(slots[0].leased()).toBe(true);
    release();
    expect(slots[0].leased()).toBe(false);

    // The regression: on the old rebuild-the-bridge design this second guest's
    // SYN trapped the wasm and TCP was dead stack-wide. Through a reused slot
    // it must still complete.
    const g2 = makeGuest();
    slots[0].lease(g2.stream);
    g2.inject(ARP_REQ);
    await sleep(150);
    g2.inject(SYN);
    await sleep(400);
    expect(g2.got.some(isSynAck)).toBe(true);
  });

  test("double lease throws; frames to an unleased slot are dropped", async () => {
    const { slots } = await makeRig();
    const g = makeGuest();
    slots[1].lease(g.stream);
    expect(() => slots[1].lease(makeGuest().stream)).toThrow(/already leased/);
    // slot 0 unleased — nothing to assert beyond "no crash": broadcast frames
    // (the ARP reply flood) hit it and are dropped by the pump.
    g.inject(ARP_REQ);
    await sleep(150);
    expect(g.got.length).toBeGreaterThanOrEqual(1);
  });
});
