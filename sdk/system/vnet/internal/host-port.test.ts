// @ts-nocheck
// The host station port (vnet.addHostPort) through the REAL vnet service: a
// station on its reserved tap exchanges 802.3+SNAP unicast and multicast with
// a guest port, leaves the guest pool whole, rejects addresses lwIP would keep
// for itself, allows one station at a time and survives a stack re-cycle.
import { test, expect, beforeAll, afterEach } from "bun:test";

let vnet;
beforeAll(async () => {
  vnet = await import("../../vnet.ts");
});

const cleanups = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) {
    try {
      c();
    } catch {}
  }
  try {
    await vnet?.disable?.({ persist: false });
  } catch {}
  try {
    const { resetGuestServicesForTests } = await import("./guest-services.ts");
    await resetGuestServicesForTests();
  } catch {}
});

const STATION = "b2:00:00:00:a7:01";
const GUEST = "b2:11:22:33:44:01";
const ATALK_MCAST = "09:00:07:ff:ff:ff";
const hex = (m) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const dstOf = (f) => Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");

async function waitFor(pred, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

/** A frame endpoint: send() injects toward the bridge, got collects what arrives. */
function endpoint() {
  let push;
  const got = [];
  return {
    got,
    send: (f) => push(f),
    to: (mac) => got.filter((f) => dstOf(f) === mac),
    stream: {
      readable: new ReadableStream({
        start(c) {
          push = (f) => c.enqueue(f);
        },
      }),
      writable: new WritableStream({
        write(f) {
          got.push(new Uint8Array(f));
        },
      }),
    },
  };
}

let seq = 0;
/** 802.3 + SNAP frame, tagged in its body so each send is identifiable. */
function snap(dst, src, oui, type) {
  const f = new Uint8Array(60);
  f.set(hex(dst), 0);
  f.set(hex(src), 6);
  f[13] = 46;
  f.set([0xaa, 0xaa, 0x03, ...oui, type >> 8, type & 0xff], 14);
  f[22] = ++seq;
  return f;
}
const DDP = [[0x08, 0x00, 0x07], 0x809b];
const AARP = [[0, 0, 0], 0x80f3];
/** Did exactly this frame (every byte) arrive at `at`? */
const arrived = (at, sent) =>
  at.got.some((f) => f.length >= sent.length && sent.every((b, i) => f[i] === b));

/** Station ↔ guest, both ways, unicast and multicast, bytes intact. */
async function exchange(station, guest) {
  const cases = [
    [guest, station, snap(ATALK_MCAST, GUEST, ...AARP), "guest multicast at station"],
    [station, guest, snap(ATALK_MCAST, STATION, ...AARP), "station multicast at guest"],
    [station, guest, snap(GUEST, STATION, ...DDP), "station unicast at guest"],
    [guest, station, snap(STATION, GUEST, ...DDP), "guest unicast at station"],
  ];
  for (const [from, to, frame, what] of cases) {
    from.send(frame);
    await waitFor(() => arrived(to, frame), what);
  }
}

/** addHostPort, with the handle detached after the test whatever happens. */
function attachStation(stream, mac = STATION) {
  const h = vnet.addHostPort(stream, { mac });
  cleanups.push(() => h.detach());
  return h;
}

/** A guest port, detached after the test. */
function attachGuest(stream) {
  const p = vnet.addPort(stream);
  cleanups.push(() => p.detach());
  return p;
}

test("a host station exchanges SNAP unicast and multicast with a guest port", async () => {
  await vnet.enable({ persist: false });
  const station = endpoint();
  const guest = endpoint();
  attachStation(station.stream);
  attachGuest(guest.stream);
  await exchange(station, guest);
});

test("the station leaves all eight guest slots free and is not listed as a guest", async () => {
  await vnet.enable({ persist: false });
  attachStation(endpoint().stream);
  for (let i = 0; i < 9; i++) attachGuest(endpoint().stream);
  const s = vnet.getStatus();
  expect(s.ports.length).toBe(9);
  expect(s.ports.filter((p) => p.attached).length).toBe(8);
  expect(s.ports.filter((p) => p.waiting).length).toBe(1);
  expect(s.ports.some((p) => p.mac === STATION)).toBe(false);
  expect(s.hostStation).toEqual({ mac: STATION, attached: true });
});

test("station MACs the bridge keeps for itself are refused", () => {
  const s = () => endpoint().stream;
  for (const mac of [
    "52:54:00:cb:00:01", // gateway
    "52:54:00:cb:02:01", // first pool tap
    "52:54:00:CB:02:08", // last pool tap, any case
    "52:54:00:cb:03:01", // the station tap itself
  ]) {
    expect(() => vnet.addHostPort(s(), { mac })).toThrow(/own address/);
  }
  expect(() => vnet.addHostPort(s(), { mac: ATALK_MCAST })).toThrow(/group address/);
  expect(() => vnet.addHostPort(s(), { mac: "b2:00:00" })).toThrow(/not an/);
  expect(vnet.getStatus().hostStation).toBe(null);
});

test("one station at a time, enabled or not; detach frees the slot", async () => {
  const h = attachStation(endpoint().stream);
  expect(() => vnet.addHostPort(endpoint().stream, { mac: "b2:00:00:00:a7:02" })).toThrow(
    /already attached/,
  );
  expect(vnet.getStatus().hostStation).toEqual({ mac: STATION, attached: false });
  h.detach();
  h.detach(); // idempotent
  attachStation(endpoint().stream, "b2:00:00:00:a7:02");
  expect(vnet.getStatus().hostStation.mac).toBe("b2:00:00:00:a7:02");
});

test("a station detached and attached again while up exchanges frames", async () => {
  await vnet.enable({ persist: false });
  const guest = endpoint();
  attachGuest(guest.stream);
  attachStation(endpoint().stream).detach();
  const station = endpoint();
  attachStation(station.stream);
  expect(vnet.getStatus().hostStation.attached).toBe(true);
  await exchange(station, guest);
});

test("the station survives disable/enable, and a detached one stays gone", async () => {
  const station = endpoint();
  const guest = endpoint();
  // Registered while the network is down: attaches on enable.
  const h = attachStation(station.stream);
  attachGuest(guest.stream);
  await vnet.enable({ persist: false });
  expect(vnet.getStatus().hostStation.attached).toBe(true);
  await exchange(station, guest);

  await vnet.disable({ persist: false });
  expect(vnet.getStatus().hostStation).toEqual({ mac: STATION, attached: false });
  await vnet.enable({ persist: false });
  expect(vnet.getStatus().hostStation.attached).toBe(true);
  await exchange(station, guest);

  h.detach();
  await vnet.disable({ persist: false });
  await vnet.enable({ persist: false });
  expect(vnet.getStatus().hostStation).toBe(null);
});
