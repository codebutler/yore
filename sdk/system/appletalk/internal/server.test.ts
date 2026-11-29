import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { wasmHost } from "../../../platform/wasm.ts";
import { memoryVfs, type MemoryVfs } from "./memory-vfs.fixture.ts";
import { AFP, OP, RecordReader, RecordWriter, type AtRecord } from "./records.ts";
import { createInbox, StationPump } from "./station.ts";
import { VolumeHost, volumeSpecs } from "./volumes.ts";
import { loadAfterTalk } from "./wasm.ts";

interface Station {
  mac: Uint8Array;
  pump: StationPump;
  /** The client session handle, once connected. */
  session: number;
}

/** A client op on `s`'s session: its payload starts with the u32 handle
 *  clientConnect answered. */
function clientOp(s: Station, op: number, payload: Uint8Array = new Uint8Array(0)) {
  return s.pump.request(op, new RecordWriter().u32(s.session).bytes(payload).done());
}

const stations: Station[] = [];
const sameMac = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);

function route(from: Station, frame: Uint8Array): void {
  const dst = frame.subarray(0, 6);
  const multicast =
    (requiredFixtureValue(dst[0], "Expected fixture value in server.test.ts") & 1) === 1;
  for (const to of stations)
    if (to !== from && (multicast || sameMac(dst, to.mac))) to.pump.receiveFrame(frame.slice());
}

async function station(mac: number[], onVolumeCall?: (call: AtRecord, s: Station) => void) {
  const inbox = createInbox();
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (f) => inbox.frames.push(f),
    event: (r) => inbox.events.push(r),
    volumeCall: (r) => inbox.volumeCalls.push(r),
    log: (level, text) => {
      if (level >= 4 && !text.includes("AFPVolumeError"))
        console.warn(`[station ${String(mac.at(-1))}] ${text}`);
    },
  });
  const self: Station = {
    mac: Uint8Array.from(mac),
    pump: new StationPump(wasm, inbox, {
      frame: (f) => {
        route(self, f);
      },
      volumeCall: (call) => onVolumeCall?.(call, self),
    }),
    session: 0,
  };

  self.pump.open(self.mac, 3);
  stations.push(self);
  return self;
}

const ok = (r: AtRecord, what: string): RecordReader => {
  if (r.status !== 0)
    throw new Error(`${what}: status ${String(r.status)} ${new TextDecoder().decode(r.payload)}`);
  return new RecordReader(r.payload);
};
const str = (s: string) => new RecordWriter().str(s).done();
async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const README = "Hello from Yore.\r";
const BIG = Uint8Array.from({ length: 30_000 }, (_, i) => (i * 7 + 3) & 0xff);
let vfs: MemoryVfs;
let host: VolumeHost;
let server: Station;
let client: Station;
const volumeLog: string[] = [];

beforeAll(async () => {
  vfs = memoryVfs(
    {
      "/Home/Shared/Read Me.txt": README,
      "/Home/Shared/Big.bin": BIG,
      "/Home/Shared/Folder/Inside.txt": "nested",
      "/Home/Shared/Q3: report.txt": "colon",
      "/Home/Shared/日本語のメモ.txt": "unicode",
      "/Home/Shared/A name that is far too long for a Mac.txt": "long",
      "/Home/Shared/Café.txt": "nfd",
      "/Home/Locked/Notes.txt": "read-only",
    },
    { readOnly: ["/Home/Locked"] },
  );
  vfs.records.set("/Home/Shared/.secret", {
    id: "hidden",
    name: ".secret",
    type: "file",
    size: 1,
    modifiedAt: 0,
    hidden: true,
    blob: new Blob(["x"]),
  });
  const volumes = volumeSpecs(["/Shared", "/Locked"], (p) => vfs.isWritablePath(p), "/Home");
  host = new VolumeHost({ vfs, volumes, log: (line) => volumeLog.push(line) });
  server = await station([0x02, 0x79, 0x6f, 0x72, 0x65, 0x01], (call, s) => {
    void host.handle(call).then((reply) => {
      s.pump.volumeReply(reply);
    });
  });
  client = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x02]);
  const start = await server.pump.request(
    OP.serverStart,
    VolumeHost.encodeServerStart("Yore Test", volumes),
  );
  ok(start, "serverStart");
}, 30_000);

afterAll(async () => {
  if (process.env.AT_VOLUME_LOG) console.log(volumeLog.join("\n"));
  await host.close();
  for (const s of stations) s.pump.close();
});

test("discover → connect → guest login → volumes", async () => {
  const found = ok(
    await client.pump.request(OP.discover, new RecordWriter().u32(2000).str("AFPServer").done()),
    "discover",
  );
  expect(found.u16()).toBe(1);
  const object = found.str();
  found.str();
  found.str();
  const net = found.u16();
  const node = found.u8();
  const socket = found.u8();
  expect(object).toBe("Yore Test");

  const info = ok(
    await client.pump.request(
      OP.clientConnect,
      new RecordWriter().u16(net).u8(node).u8(socket).done(),
    ),
    "connect",
  );
  client.session = info.u32();
  expect(client.session).toBeGreaterThan(0);
  expect(info.str()).toBe("Yore Test");
  info.str(); // machine type
  const versions = Array.from({ length: info.u8() }, () => info.str());
  expect(versions).toContain("AFPVersion 2.1");
  // serverStart's options: guests allowed, no users, so the only UAM the
  // server offers is the guest's (a Mac's Chooser dims Registered User).
  expect(Array.from({ length: info.u8() }, () => info.str())).toEqual(["No User Authent"]);
  ok(await clientOp(client, OP.clientLoginGuest), "login");
  const vols = ok(await clientOp(client, OP.clientVolumes), "volumes");
  const names = Array.from({ length: vols.u16() }, () => (vols.u8(), vols.str()));
  expect(names).toEqual(["Shared", "Locked"]);
}, 30_000);

async function list(path: string) {
  const r = ok(await clientOp(client, OP.clientList, str(path)), `list ${path}`);
  return Array.from({ length: r.u16() }, () => ({
    dir: r.u8() === 1,
    data: r.u64(),
    rsrc: r.u64(),
    name: r.str(),
  }));
}

test("enumerate: names mapped for a Mac, hidden files left out", async () => {
  ok(await clientOp(client, OP.clientOpenVolume, str("Shared")), "open Shared");
  const items = await list("");
  const names = items
    .map((i) => i.name)
    .slice()
    .sort();
  expect(names).toContain("Read Me.txt");
  expect(names).toContain("Folder");
  expect(names).toContain("Q3/ report.txt"); // ':' shows as '/'
  expect(names).toContain("Café.txt"); // NFD → NFC → MacRoman
  expect(names).not.toContain(".secret");
  const mangled = names.filter((n) => n.includes("#"));
  expect(mangled).toHaveLength(2);
  for (const name of mangled) expect(Array.from(name).length).toBeLessThanOrEqual(31);
  expect(mangled.some((n) => n.startsWith("_#") && n.endsWith(".txt"))).toBe(true);
  expect(mangled.some((n) => n.startsWith("A name that is far too#"))).toBe(true);
  expect(
    requiredFixtureValue(
      items.find((i) => i.name === "Big.bin"),
      "Expected fixture value in server.test.ts",
    ).data,
  ).toBe(BIG.length);
  expect(
    requiredFixtureValue(
      items.find((i) => i.name === "Folder"),
      "Expected fixture value in server.test.ts",
    ).dir,
  ).toBe(true);
}, 30_000);

/** FPGetFileDirParms on one name in Shared's root, as a Finder asks it
 *  (the volume by reference, a directory ID and one name): its status. */
async function clientGetInfo(name: string): Promise<number> {
  const volume = ok(
    await clientOp(client, OP.clientOpenVolumeRef, new RecordWriter().str("Shared").u8(0).done()),
    "open Shared by reference",
  ).u16();
  const r = await clientOp(
    client,
    OP.clientGetInfo,
    new RecordWriter().u16(volume).u32(2).str(name).done(),
  );
  return r.status;
}

test("read: small, ranged across many packets, nested and through mangled names", async () => {
  const read = async (path: string) =>
    ok(await clientOp(client, OP.clientRead, str(path)), `read ${path}`)
      .rest()
      .slice();
  expect(new TextDecoder().decode(await read("Read Me.txt"))).toBe(README);
  expect(await read("Big.bin")).toEqual(BIG);
  expect(new TextDecoder().decode(await read("Folder/Inside.txt"))).toBe("nested");
  // KNOWN ENGINE GAP: a name with '/' (legal on HFS; a Yore ':' shows as
  // one) is listed but refused (ParamErr) by the engine's name validation
  // since 35fc66c, so it cannot be opened. Reported to the engine; when it
  // is fixed this reads "colon".
  const slash = await clientGetInfo("Q3/ report.txt");
  expect(slash).toBe(AFP.paramErr);
  const mangled = requiredFixtureValue(
    (await list("")).find((i) => i.name.startsWith("_#")),
    "Expected fixture value in server.test.ts",
  ).name;
  expect(new TextDecoder().decode(await read(mangled))).toBe("unicode");
  expect((await clientOp(client, OP.clientRead, str("Nope.txt"))).status).toBe(AFP.objectNotFound);
}, 30_000);

test("write: a new file in the folder lands in one VFS write inside a session", async () => {
  const body = Uint8Array.from({ length: 9000 }, (_, i) => (i * 13) & 0xff);
  const before = vfs.writes.length;
  ok(
    await clientOp(
      client,
      OP.clientWrite,
      new RecordWriter().str("Dropped.bin").bytes(body).done(),
    ),
    "write",
  );
  // The client answers once its last write is acknowledged; the commit
  // follows at the fork's close.
  await until(() => vfs.records.get("/Home/Shared/Dropped.bin")?.size === body.length);
  expect(await vfs.bytes("/Home/Shared/Dropped.bin")).toEqual(body);
  const record = requiredFixtureValue(
    vfs.records.get("/Home/Shared/Dropped.bin"),
    "Expected fixture value in server.test.ts",
  );
  expect(record.macType).toBe("BINA");
  // The create, then one commit for the data: never one per packet.
  const writes = vfs.writes.slice(before);
  expect(writes).toHaveLength(2);
  expect(
    requiredFixtureValue(writes[1], "Expected fixture value in server.test.ts")[1],
  ).toBeDefined();

  // Its resource fork, written through a fork opened for writing.
  const fork = ok(
    await clientOp(
      client,
      OP.clientOpenFork,
      new RecordWriter().str("Dropped.bin").u8(1).u16(0x0003).done(),
    ),
    "open rsrc",
  ).u16();
  const rsrc = new TextEncoder().encode("resource fork bytes");
  ok(
    await clientOp(
      client,
      OP.clientWriteFork,
      new RecordWriter().u16(fork).u32(0).bytes(rsrc).done(),
    ),
    "write rsrc",
  );
  ok(await clientOp(client, OP.clientCloseFork, new RecordWriter().u16(fork).done()), "close rsrc");
  await until(() => !!vfs.records.get("/Home/Shared/Dropped.bin")?.forks);
  const forks = requiredFixtureValue(
    vfs.records.get("/Home/Shared/Dropped.bin"),
    "Expected fixture value in server.test.ts",
  ).forks as { rsrc: Blob };
  expect(new Uint8Array(await forks.rsrc.arrayBuffer())).toEqual(rsrc);
  expect(
    requiredFixtureValue(
      (await list("")).find((i) => i.name === "Dropped.bin"),
      "Expected fixture value in server.test.ts",
    ).rsrc,
  ).toBe(rsrc.length);
  // The data survived the resource fork's commit.
  expect(await vfs.bytes("/Home/Shared/Dropped.bin")).toEqual(body);
}, 30_000);

test("the Mac may finish its own file: rename, then delete", async () => {
  ok(
    await clientOp(
      client,
      OP.clientRename,
      new RecordWriter().str("Dropped.bin").str("Kept.bin").done(),
    ),
    "rename",
  );
  expect(vfs.records.has("/Home/Shared/Kept.bin")).toBe(true);
  expect(vfs.records.has("/Home/Shared/Dropped.bin")).toBe(false);
  ok(await clientOp(client, OP.clientDelete, str("Kept.bin")), "delete");
  expect(vfs.records.has("/Home/Shared/Kept.bin")).toBe(false);
}, 30_000);

test("a drop box: what was there may not be changed, folders may not be written", async () => {
  const del = await clientOp(client, OP.clientDelete, str("Read Me.txt"));
  expect(del.status).toBe(AFP.accessDenied);
  const ren = await clientOp(
    client,
    OP.clientRename,
    new RecordWriter().str("Read Me.txt").str("Mine.txt").done(),
  );
  expect(ren.status).toBe(AFP.accessDenied);
  const overwrite = await clientOp(
    client,
    OP.clientOpenFork,
    new RecordWriter().str("Read Me.txt").u8(0).u16(0x0003).done(),
  );
  expect(overwrite.status).toBe(AFP.accessDenied);
  expect(new TextDecoder().decode(await vfs.bytes("/Home/Shared/Read Me.txt"))).toBe(README);
}, 30_000);

test("a read-only volume refuses writes before the host is asked", async () => {
  ok(await clientOp(client, OP.clientOpenVolume, str("Locked")), "open Locked");
  const before = volumeLog.length;
  const write = await clientOp(
    client,
    OP.clientWrite,
    new RecordWriter().str("Nope.txt").bytes(Uint8Array.of(1)).done(),
  );
  expect(write.status).toBe(AFP.volLocked);
  const del = await clientOp(client, OP.clientDelete, str("Notes.txt"));
  expect(del.status).toBe(AFP.volLocked);
  const mutating = volumeLog
    .slice(before)
    .filter((l) => !/^(volumeInfo|volumeEnumerate|volumeGetInfo) /.test(l));
  expect(mutating).toEqual([]);
  ok(await clientOp(client, OP.clientDisconnect), "disconnect");
}, 30_000);
