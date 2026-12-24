// The service's state machine over doubles: a fake station worker, LAN and
// sharing settings. No wasm, no worker.

import { expect, test } from "bun:test";
import { required } from "../../../std/testing/required.ts";
import type { StationClient, StationHandlers } from "./client.ts";
import { memoryVfs } from "./memory-vfs.fixture.ts";
import {
  decodeRecord,
  encodeRecord,
  OP,
  readServerSession,
  RecordReader,
  RecordWriter,
  type ServerSession,
} from "./records.ts";
import {
  AppleTalkService,
  engineLogShown,
  STATION_MAC,
  type AppleTalkStatus,
  type ClientRole,
  type LanState,
  type ServiceDeps,
  type SharingState,
} from "./service.ts";

/** A session entry as the engine encodes it (Embed/README.md). */
function encodeSessions(list: readonly ServerSession[]): Uint8Array {
  const w = new RecordWriter().u16(list.length);
  for (const s of list) {
    w.u32(s.id).u16(s.net).u8(s.node).u8(s.socket);
    w.u8((s.loggedIn ? 1 : 0) | (s.guest ? 2 : 0))
      .str(s.user)
      .u16(s.openForks);
    w.u8(s.volumes.length);
    for (const v of s.volumes) w.str(v);
    w.u64(s.since);
  }
  return w.done();
}

const mac = (id: number, node: number, since: number): ServerSession => ({
  id,
  net: 65280,
  node,
  socket: 252,
  loggedIn: true,
  guest: true,
  user: "",
  openForks: 0,
  volumes: ["Shared"],
  since,
});

function harness(extra: Partial<ServiceDeps> = {}) {
  let lan: LanState = { enabled: true, guests: 0 };
  let sharing: SharingState = { on: true, folders: ["/Shared"], home: "/Home", name: "Loft" };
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
  /** What serverSessions answers. */
  let sessions: ServerSession[] = [];
  const notices: string[] = [];
  /** Each serverStop's payload: [grace seconds, message] or "at once". */
  const stops: ([number, string] | "at once")[] = [];
  const service = new AppleTalkService({
    notify: (text) => notices.push(text),
    stopGraceS: 1,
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
          events.push(`reply ${String(r.op)} ${String(r.status)}`);
        },
        setTrace: () => {},
        request(op, payload = new Uint8Array(0)) {
          const name = op === OP.serverStart ? new RecordReader(payload).str() : undefined;
          record.requests.push({ op, name });
          if (op === OP.serverStop) {
            if (payload.length) {
              const r = new RecordReader(payload);
              stops.push([r.u32(), r.str()]);
            } else stops.push("at once");
            for (const frame of framesAtStop) handlers.frame(frame);
            for (const call of callsAtStop) handlers.volumeCall(call);
          }
          if (op === OP.serverSessions)
            return Promise.resolve({ status: 0, payload: encodeSessions(sessions) });
          const reply =
            op === OP.serverStart ? new RecordWriter().u16(65280).u8(42).done() : new Uint8Array(0);
          return Promise.resolve({ status: 0, payload: reply });
        },
        close() {
          events.push("close");
          record.closed = true;
          (client as { alive: boolean }).alive = false;
          return Promise.resolve();
        },
      };
      return client;
    },
    setStatus: (s) => statuses.push(s),
    timers: {
      setTimeout: (fn) => (timers.push(fn), timers.length),
      clearTimeout: () => {},
    },
    ...extra,
  });
  return {
    service,
    statuses,
    attached,
    clients,
    timers,
    events,
    wire,
    notices,
    stops,
    /** Sets what serverSessions answers. */
    sessions(next: ServerSession[]) {
      sessions = next;
    },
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
  expect(required(h.clients[0], "client 0").requests).toEqual([
    { op: OP.serverStart, name: "Loft" },
  ]);
  expect(h.statuses.map((s) => s.state)).toEqual(["off", "starting", "serving"]);
});

test("a new name or folder list restarts the server on the same station; sharing off stops only the server", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  await h.setSharing({ name: "Studio" });
  // The station stays up through a server restart (a Mac mounted in
  // Neighbors is not dropped because a Yore folder was shared).
  expect(h.clients).toHaveLength(1);
  const firstClient = required(h.clients[0], "client 0");
  expect(firstClient.closed).toBe(false);
  expect(firstClient.requests.map((r) => r.op)).toEqual([
    OP.serverStart,
    OP.serverSessions,
    OP.serverStop,
    OP.serverStart,
  ]);
  // Nobody connected: stopped at once, and no notice.
  expect(h.stops).toEqual(["at once"]);
  expect(h.notices).toEqual([]);
  expect(required(h.attached[0], "attached 0").detached).toBe(false);
  expect(h.state).toMatchObject({ state: "serving", serverName: "Studio" });
  await h.setSharing({ folders: ["/Shared", "/Photos"] });
  expect(h.state.volumes).toEqual(["Shared", "Photos"]);
  await h.setSharing({ on: false });
  expect(h.state).toMatchObject({ state: "off", reason: "File Sharing is off." });
  const lastClient = required(h.clients.at(-1), "last client");
  expect(required(lastClient.requests.at(-1), "last request").op).toBe(OP.serverStop);
  expect(lastClient.closed).toBe(false);
  expect(h.attached.every((p) => !p.detached)).toBe(true);
  // Unchanged settings do not restart.
  await h.setSharing({ on: true });
  const count = firstClient.requests.length;
  await h.service.reconcile();
  expect(firstClient.requests.length).toBe(count);
  // The network off stops the station too.
  await h.setLan({ enabled: false, guests: 1 });
  expect(firstClient.closed).toBe(true);
  expect(required(h.attached[0], "attached 0").detached).toBe(true);
});

test("the station runs with no server: a guest attached and File Sharing off", async () => {
  const h = harness();
  await h.setSharing({ on: false });
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  expect(h.clients).toHaveLength(1);
  expect(required(h.clients[0], "client 0").requests).toEqual([]);
  expect(h.attached).toEqual([{ mac: STATION_MAC, detached: false }]);
  expect(h.state).toMatchObject({ state: "off", reason: "File Sharing is off." });
});

test("a stop answers the engine's last volume calls before the volumes close", async () => {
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
  await h.setLan({ enabled: false, guests: 1 });
  expect(h.events.at(-1)).toBe("close");
  expect(h.events.slice(0, -1).sort((a, b) => a.localeCompare(b))).toEqual([
    `reply ${String(OP.volumeInfo)} -5014`,
    `reply ${String(OP.forkClose)} -5019`,
  ]);
});

test("a station stop's last frames (the engine's CloseSess to each Mac) reach the LAN before the port goes", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.frameAtStop(Uint8Array.of(1, 2, 3));
  h.frameAtStop(Uint8Array.of(4, 5, 6));
  await h.setLan({ enabled: false, guests: 1 });
  expect(required(h.attached[0], "attached 0").detached).toBe(true);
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
  required(h.clients[0], "client 0").handlers.died(new Error("wasm trap"));
  await h.service.reconcile();
  expect(h.state.state).toBe("error");
  expect(h.state.reason).toContain("wasm trap");
  expect(required(h.attached[0], "attached 0").detached).toBe(true);
  required(h.timers.at(-1), "retry timer")(); // the retry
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
    sharing: {
      state: () => ({ on: true, folders: [], home: "/Home", name: "x" }),
      onChange: () => () => {},
    },
    vfs: memoryVfs({}),
    spawn: () => {
      throw new Error("never");
    },
    setStatus: (s) => statuses.push(s),
  });
  service.start();
  expect(statuses.at(-1)?.state).toBe("unavailable");
});

test("a session entry decodes as the engine encodes it", () => {
  const entry = { ...mac(7, 123, 1_700_000_000_000), openForks: 2 };
  const r = new RecordReader(encodeSessions([entry]));
  expect(r.u16()).toBe(1);
  expect(readServerSession(r)).toEqual(entry);
  expect(r.remaining).toBe(0);
});

test("the engine's session events are the status's Macs, oldest first", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 2 });
  const handlers = required(h.clients[0], "client 0").handlers;
  handlers.sessionOpened?.(mac(2, 43, 2000));
  handlers.sessionOpened?.(mac(1, 123, 1000));
  expect(h.state.macs).toEqual([
    { session: 1, address: "65280.123", since: 1000 },
    { session: 2, address: "65280.43", since: 2000 },
  ]);
  handlers.sessionClosed?.(1, 1);
  expect(h.state.macs.map((m) => m.session)).toEqual([2]);
});

test("Macs connected: warned with the reason, given a grace period, and the user is told", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 2 });
  required(h.clients[0], "client 0").handlers.sessionOpened?.(mac(1, 123, 1000));
  h.sessions([mac(1, 123, 1000), mac(2, 43, 2000)]); // the server's own list wins
  await h.setSharing({ on: false });
  expect(h.stops).toEqual([[1, "File Sharing is off."]]);
  expect(h.notices).toEqual(["2 Macs are being disconnected from “Loft”. File Sharing is off."]);
  expect(h.state).toMatchObject({ state: "off", macs: [] });
}, 15_000);

test("a rename tells the Macs the new name", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.sessions([mac(1, 123, 1000)]);
  await h.setSharing({ name: "Studio" });
  expect(h.stops).toEqual([[1, "This computer is now named “Studio”."]]);
  expect(h.notices).toEqual([
    "1 Mac is being disconnected from “Loft”. This computer is now named “Studio”.",
  ]);
  expect(h.state).toMatchObject({ state: "serving", serverName: "Studio" });
}, 15_000);

test("the network off with Macs connected: stopped at once (nothing would reach them), the user told", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.sessions([mac(1, 123, 1000)]);
  await h.setLan({ enabled: false, guests: 1 });
  expect(h.stops).toEqual(["at once"]);
  expect(h.notices).toEqual(["1 Mac was disconnected from “Loft”. The virtual network is off."]);
});

test("the last Mac switched off by its user: no notice", async () => {
  const h = harness();
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  h.sessions([mac(1, 123, 1000)]);
  await h.setLan({ enabled: true, guests: 0 });
  expect(h.stops).toEqual(["at once"]);
  expect(h.notices).toEqual([]);
});

/** A client role that records what it hears. */
function role() {
  const heard: string[] = [];
  const r: ClientRole = {
    up: () => void heard.push("up"),
    stopping: (lanUp) => {
      heard.push(`stopping ${String(lanUp)}`);
      return Promise.resolve();
    },
    down: () => void heard.push("down"),
    sessionLost: (h, reason) => void heard.push(`lost ${String(h)} ${String(reason)}`),
    attention: (h, a) =>
      void heard.push(`attention ${String(h)} ${String(a.minutes)} ${String(a.flags)}`),
    lanChanged: (lan) => void heard.push(`lan ${String(lan.guests)}`),
  };
  return { r, heard };
}

test("the client role hears the station come up, its events, and go (sessions closed first)", async () => {
  const h = harness();
  const { r, heard } = role();
  h.service.setClientRole(r);
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  expect(heard).toEqual(["lan 1", "up"]);
  const client0 = required(h.clients[0], "client 0");
  client0.handlers.clientLost?.(3, 1);
  client0.handlers.clientAttention?.(3, {
    code: 0x8005,
    minutes: 5,
    flags: 1,
  });
  // File Sharing off stops the server only: the role keeps its station.
  await h.setSharing({ on: false });
  expect(heard).toEqual(["lan 1", "up", "lost 3 1", "attention 3 5 1"]);
  await h.setLan({ enabled: false, guests: 1 });
  expect(heard.slice(4)).toEqual(["lan 1", "stopping false", "down"]);
  expect(client0.closed).toBe(true);
});

test("the last guest leaving keeps the station for the linger, then stops it", async () => {
  const h = harness({ stationLingerMs: 40 });
  const { r, heard } = role();
  h.service.setClientRole(r);
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  await h.setLan({ enabled: true, guests: 0 });
  // The server stops at once (no Mac to serve); the station lingers.
  expect(h.state.reason).toContain("No virtual machine");
  const client0 = required(h.clients[0], "client 0");
  expect(client0.closed).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 60));
  required(h.timers.at(-1), "linger timer")(); // the linger's reconcile
  await h.service.reconcile();
  expect(client0.closed).toBe(true);
  expect(heard).toContain("down");
});

test("a dead worker takes the client role's sessions with it", async () => {
  const h = harness();
  const { r, heard } = role();
  h.service.setClientRole(r);
  h.service.start();
  await h.setLan({ enabled: true, guests: 1 });
  required(h.clients[0], "client 0").handlers.died(new Error("wasm trap"));
  await h.service.reconcile();
  expect(heard).toContain("down");
  required(h.timers.at(-1), "retry timer")(); // the retry
  await h.service.reconcile();
  expect(heard.filter((x) => x === "up")).toHaveLength(2);
});
