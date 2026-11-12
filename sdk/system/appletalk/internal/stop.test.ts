// A server stop with a Mac's write still open, end to end and headless: the
// real aftertalk.wasm twice on one simulated segment (server and a client
// standing in for the Mac's Finder), the server's volumes answered by
// ./volumes.ts over the REAL VFS (the native SQLite user store, so the VFS's
// own write path, no-op patch check included, is the one under test).
//
// The case a System 7.5 Finder makes at shut down: its invisible "Desktop"
// file's resource fork is open for writing when the session ends. The
// engine closes the fork as the session ends (and once more as the server
// closes), the close is a validated commit, and the stop must not complete
// before that commit is stored.

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wasmHost } from "../../../platform/wasm.ts";
import type { FileRecord } from "../../files.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { OP, RecordReader, RecordWriter, type AtRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { VolumeHost, volumeSpecs, type VolumeVfs } from "./volumes.ts";
import { loadAfterTalk } from "./wasm.ts";

interface Station {
  mac: Uint8Array;
  pump: StationPump;
  /** The client session handle, once connected. */
  session: number;
  /** `sessionLost` events: [handle, reason]. */
  lost: [number, number][];
}

/** A client op on `s`'s session: its payload starts with the u32 handle
 *  clientConnect answered. */
function clientOp(s: Station, op: number, payload: Uint8Array = new Uint8Array(0)) {
  return s.pump.request(op, new RecordWriter().u32(s.session).bytes(payload).done());
}

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function segment() {
  const stations: Station[] = [];
  const sameMac = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);
  const route = (from: Station, frame: Uint8Array) => {
    const dst = frame.subarray(0, 6);
    for (const to of stations)
      if (to !== from && ((dst[0]! & 1) === 1 || sameMac(dst, to.mac)))
        to.pump.receiveFrame(frame.slice());
  };
  const station = async (mac: number[], onVolumeCall?: (call: AtRecord, s: Station) => void) => {
    const inbox = createInbox();
    const wasm = await loadAfterTalk(wasmHost(), {
      sendFrame: (f) => inbox.frames.push(f),
      event: (r) => inbox.events.push(r),
      volumeCall: (r) => inbox.volumeCalls.push(r),
      log: () => {},
    });
    const self: Station = { mac: Uint8Array.from(mac), pump: null!, session: 0, lost: [] };
    self.pump = new StationPump(wasm, inbox, {
      frame: (f) => route(self, f),
      volumeCall: (call) => onVolumeCall?.(call, self),
      sessionLost: (handle, reason) => self.lost.push([handle, reason]),
    });
    self.pump.open(self.mac, 3);
    stations.push(self);
    cleanup.push(() => self.pump.close());
    return self;
  };
  return { station };
}

const ok = (r: AtRecord, what: string): RecordReader => {
  if (r.status !== 0)
    throw new Error(`${what}: status ${r.status} ${new TextDecoder().decode(r.payload)}`);
  return new RecordReader(r.payload);
};
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const str = (s: string) => new RecordWriter().str(s).done();
const bytes = (n: number, seed: number) =>
  Uint8Array.from({ length: n }, (_, i) => (i * seed) & 0xff);

/** The real VFS as the volume host sees it, with every commit slowed by `delayMs`. */
async function realVfs(delayMs: number) {
  const rootDirectory = mkdtempSync(join(tmpdir(), "yore-appletalk-stop-"));
  const files = createNativeVfs({ rootDirectory, catalog: {} });
  await files.init();
  cleanup.push(async () => {
    await files.dispose();
    rmSync(rootDirectory, { recursive: true, force: true });
  });
  await files.mkdir("/Home/Shared");
  const slow = async <T>(p: Promise<T>) => {
    await new Promise((r) => setTimeout(r, delayMs));
    return p;
  };
  const vfs: VolumeVfs = {
    list: (p) => files.list(p),
    stat: (p) => files.stat(p),
    readBlob: (p) => files.readBlob(p),
    readFork: async (p, name) => {
      const fork: unknown = await files.readFork(p, name);
      return fork instanceof Blob ? fork : null;
    },
    write: (p, r, o) => files.write(p, r, o),
    patch: (p, f, o) => files.patch(p, f, o),
    renameById: (id, to) => files.renameById(id, to),
    removeById: (id) => files.removeById(id),
    statById: (id) => files.statById(id),
    writeById: (id, r: FileRecord, o) =>
      slow(Promise.resolve()).then(() => files.writeById(id, r, o)),
    patchById: (id, f: FileRecord, o) =>
      slow(Promise.resolve()).then(() => files.patchById(id, f, o)),
    isWritablePath: (p) => files.isWritablePath(p) === true,
    beginSession: (p) => files.beginSession(p, { app: "appletalk" }),
    pathFor: (id) => files.pathFor(id),
  };
  return { files, vfs };
}

async function serve(vfs: VolumeVfs) {
  const { station } = await segment();
  const log: string[] = [];
  const warnings: string[] = [];
  const volumes = volumeSpecs(["/Shared"], (p) => vfs.isWritablePath(p));
  const host = new VolumeHost({
    vfs,
    volumes,
    log: (line) => log.push(line),
    warn: (line) => warnings.push(line),
  });
  const server = await station([0x02, 0x79, 0x6f, 0x72, 0x65, 0x01], (call, s) => {
    void host.handle(call).then((reply) => s.pump.volumeReply(reply));
  });
  const mac = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x02]);
  ok(
    await server.pump.request(
      OP.serverStart,
      VolumeHost.encodeVolumes(new RecordWriter().str("Yore Test"), volumes).done(),
    ),
    "serverStart",
  );
  const found = ok(
    await mac.pump.request(OP.discover, new RecordWriter().u32(2000).str("AFPServer").done()),
    "discover",
  );
  found.u16();
  found.str();
  found.str();
  found.str();
  mac.session = ok(
    await mac.pump.request(
      OP.clientConnect,
      new RecordWriter().u16(found.u16()).u8(found.u8()).u8(found.u8()).done(),
    ),
    "connect",
  ).u32();
  ok(await clientOp(mac, OP.clientLoginGuest), "login");
  ok(await clientOp(mac, OP.clientOpenVolume, str("Shared")), "open Shared");
  return { host, server, mac, log, warnings };
}

async function writeFork(mac: Station, name: string, data: Uint8Array, close: boolean) {
  const fork = ok(
    await clientOp(mac, OP.clientOpenFork, new RecordWriter().str(name).u8(1).u16(0x0003).done()),
    `open ${name} rsrc`,
  ).u16();
  // One write is one ASP command, at most a quantum: 4 KB at a time, as a
  // Finder copies.
  for (let at = 0; at < data.length; at += 4096)
    ok(
      await clientOp(
        mac,
        OP.clientWriteFork,
        new RecordWriter()
          .u16(fork)
          .u32(at)
          .bytes(data.subarray(at, at + 4096))
          .done(),
      ),
      `write ${name} rsrc @${at}`,
    );
  if (close)
    ok(await clientOp(mac, OP.clientCloseFork, new RecordWriter().u16(fork).done()), "close");
}

/** The service's stop, as service.ts runs it: serverStop, waited for while
 *  the engine is still closing forks, then the volumes drain and release;
 *  the station is closed after (by cleanup). */
async function stop(server: Station, host: VolumeHost, idleMs: number) {
  const answer = await host.stopping(() => server.pump.request(OP.serverStop), idleMs, 20_000);
  await host.close();
  return answer;
}

test("a resource fork still open at a server stop is committed before the stop completes", async () => {
  const { files, vfs } = await realVfs(150);
  const { host, server, mac, log, warnings } = await serve(vfs);
  // The Finder's Desktop file: made, its resource fork written and closed
  // once, then opened again and left open while the Mac shuts down.
  ok(
    await clientOp(
      mac,
      OP.clientWrite,
      new RecordWriter().str("Desktop").bytes(new Uint8Array(0)).done(),
    ),
    "create Desktop",
  );
  await writeFork(mac, "Desktop", bytes(286, 3), true);
  const last = bytes(26_904, 7);
  await writeFork(mac, "Desktop", last, false);

  const answer = await stop(server, host, 2000);
  expect(answer?.status).toBe(0);
  const stored = await files.readFork("/Home/Shared/Desktop", "rsrc");
  expect(stored?.size).toBe(last.length);
  expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(last);
  // The engine's second close of the same fork is answered as done.
  const closes = log.filter((l) => l.startsWith("forkClose"));
  expect(closes.some((l) => l.includes("(already closed) → 0"))).toBe(true);
  expect(closes.every((l) => / → 0\b/.test(l))).toBe(true);
  expect(log.some((l) => l === "commit /Home/Shared/Desktop [rsrc] 26904 B")).toBe(true);
  expect(warnings).toEqual([]);
  // The stopping server told the Mac: CloseSess, seen as the session lost
  // because its server closed it (reason 1), not a 2-minute timeout.
  await until(() => mac.lost.length > 0);
  expect(mac.lost).toEqual([[mac.session, 1]]);
}, 30_000);

test("a stop waits while the engine is still closing forks, however slow the commits", async () => {
  // Two forks open, each commit slower than the stop's idle wait: the
  // engine closes them one at a time, the second close only after the
  // first commit is answered. A fixed deadline dropped the second write.
  const { files, vfs } = await realVfs(2500);
  const { host, server, mac, log, warnings } = await serve(vfs);
  const data = { One: bytes(5000, 11), Two: bytes(3000, 13) };
  for (const [name, body] of Object.entries(data)) {
    ok(
      await clientOp(
        mac,
        OP.clientWrite,
        new RecordWriter().str(name).bytes(new Uint8Array(0)).done(),
      ),
      `create ${name}`,
    );
    await writeFork(mac, name, body, false);
  }
  const answer = await stop(server, host, 1000);
  if (process.env.AT_VOLUME_LOG) console.log([...log, ...warnings].join("\n"));
  expect(answer?.status).toBe(0);
  for (const [name, body] of Object.entries(data))
    expect((await files.readFork(`/Home/Shared/${name}`, "rsrc"))?.size).toBe(body.length);
  expect(log.filter((l) => l.startsWith("commit "))).toHaveLength(2);
  expect(warnings).toEqual([]);
}, 30_000);
