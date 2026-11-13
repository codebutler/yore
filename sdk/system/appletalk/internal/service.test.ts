// The service's state machine over doubles: a fake station worker, LAN and
// sharing settings. No wasm, no worker.

import { expect, test } from "bun:test";
import type { StationClient, StationHandlers } from "./client.ts";
import { memoryVfs } from "./memory-vfs.fixture.ts";
import { decodeRecord, encodeRecord, OP, RecordReader, RecordWriter } from "./records.ts";
import {
  AppleTalkService,
  engineLogShown,
  STATION_MAC,
  type AppleTalkStatus,
  type LanState,
  type SharingState,
} from "./service.ts";

function harness() {
  let lan: LanState = { enabled: true, guests: 0 };
  let sharing: SharingState = { on: true, folders: ["/Shared"], name: "Loft" };
  const lanFns = new Set<() => void>();
  const sharingFns = new Set<() => void>();
  const statuses: AppleTalkStatus[] = [];
  const attached: { mac: string; detached: boolean }[] = [];
  /** Frames the station put on the port, and what had happened by then. */
  const wire: { bytes: number[]; detached: boolean }[] = [];
  const clients: {
    requests: { op: number; name?: string }[];
    closed: boolean;
    handlers: StationHandlers;
  }[] = [];
  const timers: (() => void)[] = [];
  /** What the station saw, in order: "reply <op> <status>", "close". */
  const events: string[] = [];
  /** Volume calls the fake engine makes while it stops (as the real one
   *  closes its sessions' forks). */
  let callsAtStop: Uint8Array[] = [];
  /** Frames the fake engine sends as it stops (the real one: CloseSess). */
  let framesAtStop: Uint8Array[] = [];
  let spawnFails = false;
  const service = new AppleTalkService({
    lan: {
      state: () => lan,
      onChange: (fn) => (lanFns.add(fn), () => lanFns.delete(fn)),
      attach: (stream, mac) => {
        const port = { mac, detached: false };
        attached.push(port);
        void stream.readable.pipeTo(
          new WritableStream({
            write: (frame) => void wire.push({ bytes: [...frame], detached: port.detached }),
          }),
        );
        return { detach: () => void (port.detached = true) };
      },
    },
    sharing: {
      state: () => sharing,
      onChange: (fn) => (sharingFns.add(fn), () => sharingFns.delete(fn)),
    },
    vfs: memoryVfs({ "/Home/Shared/a.txt": "a" }),
    spawn(handlers) {
      if (spawnFails) throw new Error("Desktop workers are not bound");
      const record = { requests: [] as { op: number; name?: string }[], closed: false, handlers };
      clients.push(record);
      const client: StationClient = {
        alive: true,
        open: async () => {},
        sendFrame: () => {},
        volumeReply: (reply) => {
          const r = decodeRecord(reply);
          events.push(`reply ${r.op} ${r.status}`);
        },
        setTrace: () => {},
        async request(op, payload = new Uint8Array(0)) {
          const name = op === OP.serverStart ? new RecordReader(payload).str() : undefined;
          record.requests.push({ op, name });
          if (op === OP.serverStop) {
            for (const frame of framesAtStop) handlers.frame(frame);
            for (const call of callsAtStop) handlers.volumeCall(call);
          }
          const reply =
            op === OP.serverStart ? new RecordWriter().u16(65280).u8(42).done() : new Uint8Array(0);
          return { status: 0, payload: reply };
        },
        async close() {
          events.push("close");
          record.closed = true;
          (client as { alive: boolean }).alive = false;
        },
      };
      return client;
    },
    setStatus: (s) => statuses.push(s),
    timers: {
      setTimeout: (fn) => (timers.push(fn), timers.length),
      clearTimeout: () => {},
    },
  });
  return {
    service,
    statuses,
    attached,
    clients,
    timers,
    events,
    wire,
    frameAtStop(frame: Uint8Array) {
      framesAtStop = [...framesAtStop, frame];
    },
    callAtStop(call: Uint8Array) {
      callsAtStop = [...callsAtStop, call];
    },
    get state() {
      return service.status;
    },
    async setLan(next: LanState) {
      lan = next;
      for (const fn of lanFns) fn();
      await service.reconcile();
    },
    async setSharing(next: Partial<SharingState>) {
      sharing = { ...sharing, ...next };
      for (const fn of sharingFns) fn();
      await service.reconcile();
    },
    failSpawn() {
      spawnFails = true;
    },
  };
}

test("off until a guest joins; then serves under the computer's name", async () => {
  const h = harness();
  h.service.start();
  await h.service.reconcile();
  expect(h.state.state).toBe("off");
  expect(h.state.reason).toContain("No virtual machine");
  expect(h.clients).toHaveLength(0); // nothing loaded
  await h.setLan({ enabled: true, guests: 1 });
  expect(h.state).toMatchObject({
    state: "serving",
    serverName: "Loft",
    address: "65280.42",
    volumes: ["Shared"],
  });
  expect(h.attached).toEqual([{ mac: STATION_MAC, detached: false }]);
  expect(h.clients[0]!.requests).toEqual([{ op: OP.serverStart, name: "Loft" }]);
  expect(h.statuses.map((s) => s.state)).toEqual(["off", "starting", "serving"]);
});

test("a new name or folder list restarts the server; sharing off stops it", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  await h.setSharing({ name: "Studio" });
  expect(h.clients[0]!.closed).toBe(true);
  expect(h.clients[0]!.requests.map((r) => r.op)).toEqual([OP.serverStart, OP.serverStop]);
  expect(h.attached[0]!.detached).toBe(true);
  expect(h.state).toMatchObject({ state: "serving", serverName: "Studio" });
  await h.setSharing({ folders: ["/Shared", "/Photos"] });
  expect(h.state.volumes).toEqual(["Shared", "Photos"]);
  await h.setSharing({ on: false });
  expect(h.state).toMatchObject({ state: "off", reason: "File Sharing is off." });
  expect(h.clients.at(-1)!.closed).toBe(true);
  expect(h.attached.every((p) => p.detached)).toBe(true);
  // Unchanged settings do not restart.
  await h.setSharing({ on: true });
  const count = h.clients.length;
  await h.service.reconcile();
  expect(h.clients.length).toBe(count);
});

test("a stop answers the engine's last volume calls before the station closes", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  // As the engine ends its sessions it closes their forks; here one it
  // closed already (the engine closes each twice) and a volume call that
  // is no longer taken.
  h.callAtStop(
    encodeRecord({ id: 7, op: OP.forkClose, status: 0, payload: new RecordWriter().u32(9).done() }),
  );
  h.callAtStop(
    encodeRecord({
      id: 8,
      op: OP.volumeInfo,
      status: 0,
      payload: new RecordWriter().u16(1).done(),
    }),
  );
  await h.setSharing({ on: false });
  expect(h.events.at(-1)).toBe("close");
  expect(h.events.slice(0, -1).toSorted()).toEqual([
    `reply ${OP.volumeInfo} -5014`,
    `reply ${OP.forkClose} -5019`,
  ]);
});

test("a stop's last frames (the engine's CloseSess to each Mac) reach the LAN before the port goes", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.frameAtStop(Uint8Array.of(1, 2, 3));
  h.frameAtStop(Uint8Array.of(4, 5, 6));
  await h.setSharing({ on: false });
  expect(h.attached[0]!.detached).toBe(true);
  expect(h.wire).toEqual([
    { bytes: [1, 2, 3], detached: false },
    { bytes: [4, 5, 6], detached: false },
  ]);
});

test("engine log lines: real faults are shown, a Finder's ordinary refusals are not", () => {
  const refusal =
    '[com.codebutler.aftertalk.session] OpenFork failed: AFPVolumeError(resultCode: -5018, message: "no \\".Timbuktu Host\\" in /Home/Shared")';
  expect(engineLogShown(4, refusal)).toBe(false);
  expect(engineLogShown(3, "[session] Unsupported AFP command: 0x30")).toBe(false);
  expect(engineLogShown(4, "[aspserver] tickle timeout for session 2")).toBe(true);
  expect(engineLogShown(3, "[aspserver] dropped a malformed packet")).toBe(true);
  expect(engineLogShown(2, "[afpserver] AFPServer stopped")).toBe(false);
});

test("the network going off stops it", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  await h.setLan({ enabled: false, guests: 1 });
  expect(h.state).toMatchObject({ state: "off", reason: "The virtual network is off." });
});

test("a dead worker is an error, then a retry serves again", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.clients[0]!.handlers.died(new Error("wasm trap"));
  await h.service.reconcile();
  expect(h.state.state).toBe("error");
  expect(h.state.reason).toContain("wasm trap");
  expect(h.attached[0]!.detached).toBe(true);
  h.timers.at(-1)!(); // the retry
  await h.service.reconcile();
  expect(h.state.state).toBe("serving");
  expect(h.clients).toHaveLength(2);
});

test("no workers here: unavailable, loudly", async () => {
  const h = harness();
  h.failSpawn();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  expect(h.state.state).toBe("unavailable");
  expect(h.state.reason).toContain("not bound");
});

test("no LAN on this host: unavailable", () => {
  const statuses: AppleTalkStatus[] = [];
  const service = new AppleTalkService({
    lan: null,
    sharing: { state: () => ({ on: true, folders: [], name: "x" }), onChange: () => () => {} },
    vfs: memoryVfs({}),
    spawn: () => {
      throw new Error("never");
    },
    setStatus: (s) => statuses.push(s),
  });
  service.start();
  expect(statuses.at(-1)?.state).toBe("unavailable");
});
