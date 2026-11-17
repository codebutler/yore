import { fixturePromise } from "../../../std/testing/promise.ts";
// The host station port (vnet.addHostPort) through the REAL vnet service: a
// station on its reserved tap exchanges 802.3+SNAP unicast and multicast with
// a guest port, leaves the guest pool whole, rejects addresses lwIP would keep
// for itself, allows one station at a time and survives a stack re-cycle.
import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../../vnet.ts";
import { required } from "../../../std/testing/required.ts";

let vnet: typeof Vnet | undefined;
function network(): typeof Vnet {
  return required(vnet, "vnet must load in beforeAll");
}
beforeAll(async () => {
  vnet = await import("../../vnet.ts");
});

const cleanups: Array<() => void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) {
    try {
      c();
    } catch {}
  }
  try {
    await vnet?.disable({ persist: false });
  } catch {}
  try {
    const { resetGuestServicesForTests } = await import("./guest-services.ts");
    await resetGuestServicesForTests();
  } catch {}
});

const STATION = "b2:00:00:00:a7:01";
const GUEST = "b2:11:22:33:44:01";
const ATALK_MCAST = "09:00:07:ff:ff:ff";
const hex = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const dstOf = (f: Uint8Array) =>
  Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");

async function waitFor(pred: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

/** A frame endpoint: send() injects toward the bridge, got collects what arrives. */
function endpoint() {
  let push: ((frame: Uint8Array) => void) | undefined;
  const got: Uint8Array[] = [];
  return {
    got,
    send: (f: Uint8Array) => {
      required(push, "endpoint readable must start before sending")(f);
    },
    to: (mac: string) => got.filter((f) => dstOf(f) === mac),
    stream: {
      readable: new ReadableStream<Uint8Array>({
        start(c) {
          push = (f) => {
            c.enqueue(f);
          };
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(f) {
          got.push(new Uint8Array(f));
        },
      }),
    },
  };
}

let seq = 0;
/** 802.3 + SNAP frame, tagged in its body so each send is identifiable. */
function snap(dst: string, src: string, oui: readonly number[], type: number) {
  const f = new Uint8Array(60);
  f.set(hex(dst), 0);
  f.set(hex(src), 6);
  f[13] = 46;
  f.set([0xaa, 0xaa, 0x03, ...oui, type >> 8, type & 0xff], 14);
  f[22] = ++seq;
  return f;
}
const DDP: [number[], number] = [[0x08, 0x00, 0x07], 0x809b];
const AARP: [number[], number] = [[0, 0, 0], 0x80f3];
/** Did exactly this frame (every byte) arrive at `at`? */
const arrived = (at: ReturnType<typeof endpoint>, sent: Uint8Array) =>
  at.got.some((f) => f.length >= sent.length && sent.every((b, i) => f[i] === b));

/** Station ↔ guest, both ways, unicast and multicast, bytes intact. */
async function exchange(station: ReturnType<typeof endpoint>, guest: ReturnType<typeof endpoint>) {
  const cases: Array<
    [ReturnType<typeof endpoint>, ReturnType<typeof endpoint>, Uint8Array, string]
  > = [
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
function attachStation(stream: ReturnType<typeof endpoint>["stream"], mac = STATION) {
  const h = network().addHostPort(stream, { mac });
  cleanups.push(() => {
    h.detach();
  });
  return h;
}

/** A guest port, detached after the test. */
function attachGuest(stream: ReturnType<typeof endpoint>["stream"]) {
  const p = network().addPort(stream);
  cleanups.push(() => {
    p.detach();
  });
  return p;
}

test("a host station exchanges SNAP unicast and multicast with a guest port", async () => {
  await network().enable({ persist: false });
  const station = endpoint();
  const guest = endpoint();
  attachStation(station.stream);
  attachGuest(guest.stream);
  await exchange(station, guest);
});

test("the station leaves all eight guest slots free and is not listed as a guest", async () => {
  await network().enable({ persist: false });
  attachStation(endpoint().stream);
  for (let i = 0; i < 9; i++) attachGuest(endpoint().stream);
  const s = network().getStatus();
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
    expect(() => network().addHostPort(s(), { mac })).toThrow(/own address/);
  }
  expect(() => network().addHostPort(s(), { mac: ATALK_MCAST })).toThrow(/group address/);
  expect(() => network().addHostPort(s(), { mac: "b2:00:00" })).toThrow(/not an/);
  expect(network().getStatus().hostStation).toBe(null);
});

test("one station at a time, enabled or not; detach frees the slot", () =>
  fixturePromise(() => {
    const h = attachStation(endpoint().stream);
    expect(() => network().addHostPort(endpoint().stream, { mac: "b2:00:00:00:a7:02" })).toThrow(
      /already attached/,
    );
    expect(network().getStatus().hostStation).toEqual({ mac: STATION, attached: false });
    h.detach();
    h.detach(); // idempotent
    attachStation(endpoint().stream, "b2:00:00:00:a7:02");
    expect(required(network().getStatus().hostStation, "station must be registered").mac).toBe(
      "b2:00:00:00:a7:02",
    );
  }));

test("a station detached and attached again while up exchanges frames", async () => {
  await network().enable({ persist: false });
  const guest = endpoint();
  attachGuest(guest.stream);
  attachStation(endpoint().stream).detach();
  const station = endpoint();
  attachStation(station.stream);
  expect(required(network().getStatus().hostStation, "station must be registered").attached).toBe(
    true,
  );
  await exchange(station, guest);
});

test("the station survives disable/enable, and a detached one stays gone", async () => {
  const station = endpoint();
  const guest = endpoint();
  // Registered while the network is down: attaches on enable.
  const h = attachStation(station.stream);
  attachGuest(guest.stream);
  await network().enable({ persist: false });
  expect(required(network().getStatus().hostStation, "station must be registered").attached).toBe(
    true,
  );
  await exchange(station, guest);

  await network().disable({ persist: false });
  expect(network().getStatus().hostStation).toEqual({ mac: STATION, attached: false });
  await network().enable({ persist: false });
  expect(required(network().getStatus().hostStation, "station must be registered").attached).toBe(
    true,
  );
  await exchange(station, guest);

  h.detach();
  await network().disable({ persist: false });
  await network().enable({ persist: false });
  expect(network().getStatus().hostStation).toBe(null);
});
