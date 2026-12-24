import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wasmHost } from "../../../platform/wasm.ts";
import type { FileRecord } from "../../files.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import type { StoreTimes } from "../../neighbors/internal/held-writes.ts";
import { OP, RecordReader, RecordWriter, STATUS, type AtRecord } from "./records.ts";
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
  /** clientAttention events: raw AFP attention codes. */
  attentions: number[];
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

function segment() {
  return fixturePromise(() => {
    const stations: Station[] = [];
    const sameMac = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);
    const route = (from: Station, frame: Uint8Array) => {
      const dst = frame.subarray(0, 6);
      for (const to of stations)
        if (
          to !== from &&
          ((requiredFixtureValue(dst[0], "Expected fixture value in stop.test.ts") & 1) === 1 ||
            sameMac(dst, to.mac))
        )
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
      const self: Station = {
        mac: Uint8Array.from(mac),
        pump: new StationPump(wasm, inbox, {
          frame: (f) => {
            route(self, f);
          },
          volumeCall: (call) => onVolumeCall?.(call, self),
          sessionLost: (handle, reason) => self.lost.push([handle, reason]),
          clientAttention: (_handle, code) => self.attentions.push(code),
        }),
        session: 0,
        lost: [],
        attentions: [],
      };

      self.pump.open(self.mac, 3);
      stations.push(self);
      cleanup.push(() => {
        self.pump.close();
      });
      return self;
    };
    return { station };
  });
}

const ok = (r: AtRecord, what: string): RecordReader => {
  if (r.status !== 0)
    throw new Error(`${what}: status ${String(r.status)} ${new TextDecoder().decode(r.payload)}`);
  return new RecordReader(r.payload);
};
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
async function untilStored(check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await check())) {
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
  /** Commits started (writeById / patchById), for a test to stop on. */
  const commits = { started: 0 };
  const slow = async <T>(p: Promise<T>) => {
    commits.started++;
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
    isWritablePath: (p) => files.isWritablePath(p),
    beginSession: (p) => files.beginSession(p, { app: "appletalk" }),
    pathFor: (id) => files.pathFor(id),
    keepOld: async (id) => (await files.checkpointById(id)) !== null,
  };
  return { files, vfs, commits };
}

async function serve(
  vfs: VolumeVfs,
  isShared?: (path: string) => boolean,
  storeTimes?: Partial<StoreTimes>,
) {
  const { station } = await segment();
  const log: string[] = [];
  const warnings: string[] = [];
  const notices: string[] = [];
  const volumes = volumeSpecs(["/Shared"], (p) => vfs.isWritablePath(p), "/Home");
  const host = new VolumeHost({
    vfs,
    volumes,
    log: (line) => log.push(line),
    warn: (line) => warnings.push(line),
    tell: ({ text }) => notices.push(text),
    isShared,
    storeTimes,
  });
  const server = await station([0x02, 0x79, 0x6f, 0x72, 0x65, 0x01], (call, s) => {
    void host.handle(call).then((reply) => {
      s.pump.volumeReply(reply);
    });
  });
  const mac = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x02]);
  ok(
    await server.pump.request(OP.serverStart, VolumeHost.encodeServerStart("Yore Test", volumes)),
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
  return { host, server, mac, log, warnings, notices };
}

async function writeFork(
  mac: Station,
  name: string,
  data: Uint8Array,
  close: boolean,
): Promise<number> {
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
      `write ${name} rsrc @${String(at)}`,
    );
  if (close)
    ok(await clientOp(mac, OP.clientCloseFork, new RecordWriter().u16(fork).done()), "close");
  return fork;
}

async function create(mac: Station, name: string) {
  ok(
    await clientOp(
      mac,
      OP.clientWrite,
      new RecordWriter().str(name).bytes(new Uint8Array(0)).done(),
    ),
    `create ${name}`,
  );
}

/** The service's stop, as service.ts runs it: serverStop (with a grace
 *  period and a message, or at once), waited for while volume calls run,
 *  then the volumes drain and release; the station is closed after (by
 *  cleanup). */
async function stop(server: Station, host: VolumeHost, idleMs: number, graceS = 0) {
  const payload = graceS
    ? new RecordWriter().u32(graceS).str("File Sharing is off.").done()
    : new Uint8Array(0);
  const answer = await host.stopping(
    () => server.pump.request(OP.serverStop, payload),
    idleMs,
    20_000,
    graceS * 1000,
  );
  await host.close();
  return answer;
}

test("what a Mac had written to a file it left open is stored when the server stops", async () => {
  const { files, vfs } = await realVfs(0);
  const { host, server, mac, log, notices } = await serve(vfs);
  // A copy in progress: the file made, its resource fork half written and
  // still open. A finished file is beside it.
  await create(mac, "Done");
  await writeFork(mac, "Done", bytes(3000, 5), true);
  await create(mac, "Copy");
  await writeFork(mac, "Copy", bytes(9000, 7), false);
  expect(host.filesBeingWritten).toBe(1);

  const answer = await stop(server, host, 2000);
  expect(answer?.status).toBe(0);
  expect((await files.readFork("/Home/Shared/Copy", "rsrc"))?.size).toBe(9000);
  expect((await files.readFork("/Home/Shared/Done", "rsrc"))?.size).toBe(3000);
  expect(log.filter((l) => l.startsWith("commit "))).toEqual([
    "commit /Home/Shared/Done [rsrc] 3000 B",
    "commit /Home/Shared/Copy [rsrc] 9000 B",
  ]);
  // Only the one that was cut off may be incomplete.
  expect(notices).toEqual(["“Copy” may be incomplete."]);
  // The stopping server told the Mac: CloseSess, seen as the session lost
  // because its server closed it (reason 1), not a 2-minute timeout.
  await until(() => mac.lost.length > 0);
  expect(mac.lost).toEqual([[mac.session, 1]]);
}, 30_000);

test("a stop with a commit already running waits for it, keeps it, and does not deadlock", async () => {
  // The Mac's own close is a slow commit; serverStop is sent while it runs.
  // serverStop completes only after the host answers it.
  const { files, vfs, commits } = await realVfs(2500);
  const { host, server, mac, log, warnings } = await serve(vfs);
  const data = bytes(5000, 11);
  await create(mac, "One");
  const fork = await writeFork(mac, "One", data, false);
  const closing = clientOp(mac, OP.clientCloseFork, new RecordWriter().u16(fork).done());
  await until(() => commits.started > 0);
  const started = Date.now();
  const answer = await stop(server, host, 1000);
  expect(answer?.status).toBe(0);
  // The commit was kept (below), but the engine closes the session before
  // the in-progress FPCloseFork's reply goes out, so the Mac may see its
  // close fail (-7, session lost) rather than succeed: an engine report.
  expect([0, STATUS.sessionLost]).toContain((await closing).status);
  expect(Date.now() - started).toBeLessThan(15_000);
  expect((await files.readFork("/Home/Shared/One", "rsrc"))?.size).toBe(data.length);
  expect(log.filter((l) => l.startsWith("commit "))).toHaveLength(1);
  expect(warnings).toEqual([]);
}, 30_000);

test("a stop with a grace period warns the Mac first, and a copy it finishes in time is kept", async () => {
  const { files, vfs } = await realVfs(0);
  const { host, server, mac, warnings } = await serve(vfs);
  const stopping = stop(server, host, 1000, 2);
  // The AFP 2.1 attention: shutdown (0x8000) with a server message
  // (0x2000), in 0 minutes (2 s rounded down: "shutting down now").
  await until(() => mac.attentions.length > 0);
  expect(mac.attentions[0]).toBe(0xa000);
  // Still served during the grace: a whole new file lands.
  await create(mac, "Late");
  await writeFork(mac, "Late", bytes(2000, 3), true);
  expect((await stopping)?.status).toBe(0);
  expect((await files.readFork("/Home/Shared/Late", "rsrc"))?.size).toBe(2000);
  expect(warnings).toEqual([]);
  await until(() => mac.lost.length > 0);
  expect(mac.lost).toEqual([[mac.session, 1]]);
}, 30_000);

test("File Sharing off mid-copy: the next write is refused, what came before it is kept", async () => {
  // Measured on System 7.5: the Finder copies the data fork, closes it
  // (stored), then the resource fork. Sharing goes off during the resource
  // fork: its next write is refused (the share is gone at once).
  const { files, vfs } = await realVfs(0);
  let shared = true;
  const { host, server, mac, notices } = await serve(vfs, () => shared);
  ok(
    await clientOp(
      mac,
      OP.clientWrite,
      new RecordWriter().str("Half").bytes(bytes(5000, 3)).done(),
    ),
    "data fork",
  );
  const fork = await writeFork(mac, "Half", bytes(4096, 5), false);
  shared = false;
  const refused = await clientOp(
    mac,
    OP.clientWriteFork,
    new RecordWriter().u16(fork).u32(4096).bytes(bytes(4096, 7)).done(),
  );
  expect(refused.status).not.toBe(0);
  expect((await stop(server, host, 1000, 1))?.status).toBe(0);
  expect((await files.stat("/Home/Shared/Half"))?.size).toBe(5000);
  expect((await files.readFork("/Home/Shared/Half", "rsrc"))?.size).toBe(4096);
  expect(notices).toEqual(["“Half” may be incomplete."]);
}, 30_000);

test("a Mac switched off with a saved document open: the save is there, and the one before in the history", async () => {
  const { files, vfs } = await realVfs(0);
  const { host, server, mac, notices } = await serve(vfs, undefined, { quietMs: 100 });
  const open = async () =>
    ok(
      await clientOp(
        mac,
        OP.clientOpenFork,
        new RecordWriter().str("Letter").u8(0).u16(0x0003).done(),
      ),
      "open Letter",
    ).u16();
  const write = async (fork: number, text: string) =>
    ok(
      await clientOp(
        mac,
        OP.clientWriteFork,
        new RecordWriter().u16(fork).u32(0).bytes(new TextEncoder().encode(text)).done(),
      ),
      "write Letter",
    );
  const stored = async () => (await files.readBlob("/Home/Shared/Letter")).text();
  await create(mac, "Letter");
  const fork = await open();
  await write(fork, "First letter");
  const paused = async () => host.filesBeingWritten === 0 && stored();
  await untilStored(async () => (await paused()) === "First letter");
  await write(fork, "Other letter");
  await untilStored(async () => (await paused()) === "Other letter");

  await stop(server, host, 1000);
  expect(await stored()).toBe("Other letter");
  expect(notices).toEqual([]);
  const kept = await Promise.all(
    (await files.listVersions("/Home/Shared/Letter")).map(async ({ vid }) => {
      const id = (await files.stat("/Home/Shared/Letter"))?.id ?? "";
      const snapshot = (await files.readVersionById(id, vid))?.snapshot;
      const blob = snapshot?.blob;
      return blob instanceof Blob ? blob.text() : "";
    }),
  );
  expect(kept).toContain("First letter");
}, 30_000);

test("a write refused once and then finished whole is kept", async () => {
  // The guard on the above: a fork dropped by the use-time check, then the
  // same file written again and closed, is a finished file.
  const { files, vfs } = await realVfs(0);
  let shared = true;
  const { host, server, mac, notices } = await serve(vfs, () => shared);
  await create(mac, "Again");
  const fork = await writeFork(mac, "Again", bytes(4096, 5), false);
  shared = false;
  expect(
    (
      await clientOp(
        mac,
        OP.clientWriteFork,
        new RecordWriter().u16(fork).u32(4096).bytes(bytes(10, 7)).done(),
      )
    ).status,
  ).not.toBe(0);
  shared = true;
  // (What was taken before is stored: the second writing goes over all of it.)
  await writeFork(mac, "Again", bytes(5000, 9), true);
  expect((await stop(server, host, 1000))?.status).toBe(0);
  expect((await files.readFork("/Home/Shared/Again", "rsrc"))?.size).toBe(5000);
  expect(notices).toEqual([]);
}, 30_000);
