// The Neighbors source for classic Macs, end to end and headless: the real
// aftertalk.wasm twice on one simulated segment. One station is "the Mac" —
// the engine's own AFP server with users, guests and a volume password, its
// volumes answered by a Mac-like in-memory host (./mac-volume.fixture.ts);
// the other is Yore's station, its client role the source under test, read
// through the real Neighbors composite (neighbors/internal/sources.ts).

import { rejects } from "node:assert/strict";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { required } from "../../../std/testing/required.ts";
import { wasmHost } from "../../../platform/wasm.ts";
import { now as clockNow } from "../../../std/time.ts";
import { writeLocalStorage } from "../../../platform/storage.ts";
import { bindStorageHost, storageHostBound } from "../../../platform/storage-host.ts";
import {
  createNeighborSourceRegistry,
  createNeighborsFs,
  type NeighborCredentials,
  type NeighborsFs,
} from "../../neighbors/internal/sources.ts";
import { AfpSession, UAM } from "./afp.ts";
import { MacVolumeHost, serverStartPayload } from "./mac-volume.fixture.ts";
import { AppleTalkNeighbors } from "./neighbors-source.ts";
import { AFP, encodeRecord, OP, RecordReader, RecordWriter, type AtRecord } from "./records.ts";
import type { StationAccess } from "./service.ts";
import { createInbox, StationPump } from "./station.ts";
import { loadAfterTalk } from "./wasm.ts";

interface Station {
  mac: Uint8Array;
  pump: StationPump;
}

const stations: Station[] = [];
const sameMac = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);
function route(from: Station, frame: Uint8Array): void {
  const dst = frame.subarray(0, 6);
  const multicast = ((dst[0] ?? 0) & 1) === 1;
  for (const to of stations)
    if (to !== from && (multicast || sameMac(dst, to.mac))) to.pump.receiveFrame(frame.slice());
}

const engineLines: string[] = [];
async function station(
  mac: number[],
  out: {
    volumeCall?: (call: AtRecord, s: Station) => void;
    sessionLost?: (handle: number, reason: number) => void;
    attention?: (handle: number, code: number, minutes: number, flags: number) => void;
  } = {},
): Promise<Station> {
  const inbox = createInbox();
  const wasm = await loadAfterTalk(wasmHost(), {
    sendFrame: (f) => inbox.frames.push(f),
    event: (r) => inbox.events.push(r),
    volumeCall: (r) => inbox.volumeCalls.push(r),
    log: (_level, text) => engineLines.push(text),
  });
  let self: Station | null = null;
  const pump = new StationPump(wasm, inbox, {
    frame: (f) => {
      if (self) route(self, f);
    },
    volumeCall: (call) => {
      if (self) out.volumeCall?.(call, self);
    },
    sessionLost: (h, r) => {
      out.sessionLost?.(h, r);
    },
    clientAttention: (h, c, m, f) => {
      out.attention?.(h, c, m, f);
    },
  });
  self = { mac: Uint8Array.from(mac), pump };
  self.pump.open(self.mac, 1);
  stations.push(self);
  return self;
}

/** Timers that never fire: discovery runs only when a test asks. */
const still = { setTimeout: () => 0, clearTimeout: () => {} };

const BIG = Uint8Array.from({ length: 1_300_000 }, (_, i) => (i * 31 + 7) & 0xff);
const RSRC = Uint8Array.from({ length: 5000 }, (_, i) => (i * 13 + 1) & 0xff);
let host: MacVolumeHost;
let mac: Station;
let yore: Station;
let source: AppleTalkNeighbors;
let fs: NeighborsFs;
const notices: string[] = [];
/** Every op Yore's station was asked for, in order. */
const ops: number[] = [];
const PASSWORD = "s3cr3t!";

function start(opts: { guests: boolean }) {
  return mac.pump.request(
    OP.serverStart,
    serverStartPayload({
      name: "Quadra 650",
      volumes: [
        { id: 1, name: "Apple Extras" },
        { id: 2, name: "Infinite HD", readOnly: true },
        { id: 3, name: "Payroll", password: "ledger" },
      ],
      guests: opts.guests,
      users: [{ name: "alice", password: PASSWORD }],
    }),
  );
}

/** A memory store, so the debug trace is on and its lines can be checked. */
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get: (k: string) => map.get(k) ?? null,
    set: (k: string, v: string) => void map.set(k, v),
    delete: (k: string) => void map.delete(k),
    clear: () => {
      map.clear();
    },
    entries: (prefix = "") => [...map].filter(([k]) => k.startsWith(prefix)),
  };
}
const traced: string[] = [];

beforeAll(async () => {
  if (!storageHostBound())
    bindStorageHost({
      local: memoryStorage(),
      session: memoryStorage(),
      onLocalChange: () => () => {},
    });
  writeLocalStorage("yore.appletalk.debug", "1");
  const debug = console.debug;
  console.debug = (...parts: unknown[]) => void traced.push(parts.map(String).join(" "));
  void debug;
  host = new MacVolumeHost([
    {
      id: 1,
      name: "Apple Extras",
      files: {
        "Read Me": { data: "Hello from a Mac.\r", type: "TEXT", creator: "ttxt" },
        "Big.bin": BIG,
        SimpleText: { data: new Uint8Array(0), rsrc: RSRC, type: "APPL", creator: "ttxt" },
        "Folder/Inside.txt": "nested",
        Many: "",
        ...Object.fromEntries(
          Array.from({ length: 150 }, (_, i) => [
            `Many/File ${String(i).padStart(3, "0")}`,
            String(i),
          ]),
        ),
      },
    },
    { id: 2, name: "Infinite HD", files: { "Locked.txt": "read only" } },
    { id: 3, name: "Payroll", files: { "March.txt": "Totals only." } },
  ]);
  mac = await station([0x02, 0x00, 0x00, 0x00, 0x00, 0x0a], {
    volumeCall: (call, s) => {
      void host.handle(call).then((reply) => {
        s.pump.volumeReply(reply);
      });
    },
  });
  source = new AppleTalkNeighbors({ timers: still });
  yore = await station([0x02, 0x79, 0x6f, 0x72, 0x65, 0x01], {
    sessionLost: (h, r) => {
      source.sessionLost(h, r);
    },
    attention: (h, code, minutes, flags) => {
      source.attention(h, { code, minutes, flags });
    },
  });
  const access: StationAccess = {
    async request(op, payload) {
      ops.push(op);
      const r = await yore.pump.request(op, payload);
      return { status: r.status, payload: r.payload };
    },
    serverAddress: () => null,
  };
  const started = await start({ guests: true });
  expect(started.status).toBe(0);
  const registry = createNeighborSourceRegistry();
  registry.register(source.source);
  fs = createNeighborsFs({
    registry,
    invalidate: () => {},
    notice: (text) => notices.push(text),
  });
  source.up(access);
}, 30_000);

afterAll(async () => {
  if (process.env.AT_TRACE) await Bun.write(process.env.AT_TRACE, traced.join("\n"));
  for (const s of stations) s.pump.close();
});

const guest: NeighborCredentials = { method: "guest" };
const alice = (password = PASSWORD): NeighborCredentials => ({
  method: "password",
  user: "alice",
  password,
});

describe("discovery and hosts", () => {
  test("the Mac is listed by its name with what it offers, and nothing but NBP and server info was sent", async () => {
    await source.refresh();
    // The server info of a newly seen server arrives after the round's names.
    await source.refresh();
    const listed = (await fs.list("/")) as { name: string; icon: string }[];
    expect(listed.map((h) => h.name)).toEqual(["Quadra 650"]);
    expect(required(listed[0], "listed[0]").icon).toBe("px-retro-pc");
    const status = required(fs.hostAt("Quadra 650"), "Quadra 650 status");
    expect(status.state).toBe("available");
    expect(status.signIn).toEqual(["guest", "password"]);
    // Listing, stat and reads of a host that is not connected never connect.
    expect(await fs.list("/Quadra 650")).toEqual([]);
    expect(await fs.stat("/Quadra 650/Apple Extras/Read Me")).toBeNull();
    expect(fs.readsBytes("/Quadra 650/Apple Extras/Read Me")).toBe(false);
    expect(fs.isWritablePath("/Quadra 650/Apple Extras/x")).toBe(false);
    expect(new Set(ops)).toEqual(new Set([OP.discover, OP.clientServerInfo]));
  }, 30_000);
});

describe("a guest session", () => {
  test("connect as guest, volumes, mount, list with paging, stat", async () => {
    expect(await fs.connect("Quadra 650", { credentials: guest })).toEqual({ ok: true });
    const vols = await fs.volumes("Quadra 650");
    expect(vols.map((v) => [v.name, !!v.needsPassword, v.mounted])).toEqual([
      ["Apple Extras", false, false],
      ["Infinite HD", false, false],
      ["Payroll", true, false],
    ]);
    const m = await fs.mountVolume("Quadra 650", "/Apple Extras");
    expect(m).toEqual({ ok: true, path: "/Neighbors/Quadra 650/Apple Extras" });
    const root = (await fs.list("/Quadra 650/Apple Extras")) as Record<string, unknown>[];
    const names = root.map((r) => String(r.name)).sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(["Big.bin", "Folder", "Many", "Read Me", "SimpleText"]);
    const readMe = required(
      root.find((r) => r.name === "Read Me"),
      "Read Me",
    );
    expect(readMe).toMatchObject({
      type: "file",
      path: "/Quadra 650/Apple Extras/Read Me",
      macType: "TEXT",
      macCreator: "ttxt",
      mime: "text/plain",
      size: "Hello from a Mac.\r".length,
    });
    // Dates are in the desktop's clock (std/time: the year pinned to 2003).
    expect(Math.abs((readMe.modifiedAt as number) - clockNow())).toBeLessThan(120_000);
    const app = required(
      root.find((r) => r.name === "SimpleText"),
      "SimpleText",
    );
    expect(app).toMatchObject({ macType: "APPL", forkLengths: { rsrc: RSRC.length } });
    expect(root.find((r) => r.name === "Folder")).toMatchObject({ type: "folder", count: 1 });
    // 150 entries: three FPEnumerate pages.
    const before = ops.filter((op) => op === OP.clientEnumerate).length;
    const many = await fs.list("/Quadra 650/Apple Extras/Many");
    expect(many).toHaveLength(150);
    expect(ops.filter((op) => op === OP.clientEnumerate).length - before).toBeGreaterThanOrEqual(3);
    expect(await fs.stat("/Quadra 650/Apple Extras/Folder/Inside.txt")).toMatchObject({
      name: "Inside.txt",
      size: 6,
    });
    expect(await fs.stat("/Quadra 650/Apple Extras/Nope")).toBeNull();
  }, 60_000);

  test("reads: whole, ranged across many packets, and the resource fork", async () => {
    const readMe = await fs.readBlob("/Quadra 650/Apple Extras/Read Me");
    expect(await readMe.text()).toBe("Hello from a Mac.\r");
    const reader = await fs.openReadSource("/Quadra 650/Apple Extras/Big.bin");
    expect(reader.size).toBe(BIG.length);
    const middle = await reader.read(100_000, 1_100_000);
    expect(middle).toEqual(BIG.subarray(100_000, 1_200_000));
    const tail = await reader.read(BIG.length - 10, 100);
    expect(tail).toEqual(BIG.subarray(BIG.length - 10));
    await reader.close();
    const fork = required(await fs.readFork("/Quadra 650/Apple Extras/SimpleText", "rsrc"), "rsrc");
    expect(new Uint8Array(await fork.arrayBuffer())).toEqual(RSRC);
    expect(await fs.readFork("/Quadra 650/Apple Extras/Read Me", "rsrc")).toBeNull();
  }, 60_000);

  test("writes: a new text file, replace, mkdir, rename, move, delete (a folder with its contents)", async () => {
    const at = "/Quadra 650/Apple Extras";
    expect(fs.isWritablePath(`${at}/Note.txt`)).toBe(true);
    const made = await fs.write(`${at}/Note.txt`, { type: "note", body: "Hi from Yore" });
    expect(made).toMatchObject({ name: "Note.txt", macType: "TEXT", macCreator: "ttxt", size: 12 });
    expect(new TextDecoder().decode(required(host.find(1, "Note.txt"), "Note.txt").data)).toBe(
      "Hi from Yore",
    );
    // Replace: the data fork is rewritten, the Finder info kept.
    await fs.write(`${at}/Note.txt`, { type: "file", blob: new Blob(["shorter"]) });
    const note = required(host.find(1, "Note.txt"), "Note.txt");
    expect(new TextDecoder().decode(note.data)).toBe("shorter");
    expect(String.fromCharCode(...note.finderInfo.subarray(0, 4))).toBe("TEXT");
    // An editor saving in place (Text's patchById) and a rename by id.
    const id = (made as { id: string }).id;
    await fs.patchById(id, { body: "edited in Text" });
    expect(new TextDecoder().decode(required(host.find(1, "Note.txt"), "Note.txt").data)).toBe(
      "edited in Text",
    );
    // Saving the same text again (Text saves on close) sends nothing.
    const writes = ops.filter((op) => op === OP.clientForkWrite).length;
    await fs.patchById(id, { body: "edited in Text" });
    expect(ops.filter((op) => op === OP.clientForkWrite).length).toBe(writes);
    await fs.write(`${at}/Note.txt`, { type: "file", blob: new Blob(["shorter"]) });
    await fs.mkdir(`${at}/Projects`);
    expect(host.find(1, "Projects")?.dir).toBe(true);
    await fs.move(`${at}/Note.txt`, `${at}/Notes.txt`);
    expect(host.find(1, "Notes.txt")).not.toBeNull();
    await fs.move(`${at}/Notes.txt`, `${at}/Projects/Notes.txt`);
    expect(host.find(1, "Projects/Notes.txt")).not.toBeNull();
    expect(await fs.stat(`${at}/Projects/Notes.txt`)).toMatchObject({ size: 7 });
    await fs.remove(`${at}/Projects`);
    expect(host.find(1, "Projects")).toBeNull();
    expect(((await fs.list(at)) as { name: string }[]).map((r) => r.name)).not.toContain(
      "Projects",
    );
  }, 60_000);

  test("a file is replaced only by one that is there whole, and keeps what else it was", async () => {
    const at = "/Quadra 650/Apple Extras";
    const text = (name: string) => new TextDecoder().decode(host.find(1, name)?.data);
    const names = () =>
      [...(host.volumes.get(1)?.values() ?? [])]
        .map((node) => node.name)
        .filter((name) => name.startsWith("~yore"));
    const code = (work: Promise<unknown>) =>
      work.then(
        () => "",
        (error: unknown) => (error as { code?: string }).code,
      );
    // A document with a resource fork of its own, made in 1994.
    await fs.write(`${at}/Letter`, {
      blob: new Blob(["old words"]),
      macType: "WDBN",
      macCreator: "MSWD",
      forks: { rsrc: new Blob([RSRC]) },
    });
    const old = required(host.find(1, "Letter"), "Letter");
    old.created = -200_000_000;
    const before = (await fs.stat(`${at}/Letter`)) as { id: string };
    const replace = (blob: Blob) => fs.write(`${at}/Letter`, { type: "file", blob });
    const made = await replace(new Blob(["new words, and more"]));
    expect(text("Letter")).toBe("new words, and more");
    const now = required(host.find(1, "Letter"), "Letter");
    expect(now.id).not.toBe(old.id);
    expect(now.rsrc).toEqual(RSRC);
    expect(String.fromCharCode(...now.finderInfo.subarray(0, 8))).toBe("WDBNMSWD");
    expect(now.created | 0).toBe(-200_000_000);
    // Here it is the file it was.
    expect(made).toMatchObject({ id: before.id, size: 19 });
    expect(await fs.stat(`${at}/Letter`)).toMatchObject({ id: before.id });
    await fs.patchById(before.id, { body: "by its id" });
    expect(text("Letter")).toBe("by its id");
    expect(await fs.stat(`${at}/Letter`)).toMatchObject({ id: before.id });
    expect(names()).toEqual([]);

    // The disk fills up, or the new file cannot be put there: the old one stays.
    const large = new Blob([BIG]);
    let writes = 0;
    const refuses = (when: (call: AtRecord) => number | null) => {
      host.override = (call) => {
        const status = when(call);
        return status === null
          ? null
          : encodeRecord({ id: call.id, op: call.op, status, payload: new Uint8Array(0) });
      };
    };
    refuses((call) => (call.op === OP.forkWrite && ++writes > 3 ? AFP.diskFull : null));
    expect(await code(replace(large))).toBe("ENOSPC");
    expect(await code(fs.write(`${at}/New`, { blob: large }))).toBe("ENOSPC");
    // One that says it took more than it was sent is not believed.
    const boasts = spyOn(AfpSession.prototype, "forkWrite").mockImplementation(
      (_fork, offset, bytes) => Promise.resolve(offset + bytes.length + 1),
    );
    try {
      expect(await code(replace(large))).toBe("EIO");
    } finally {
      boasts.mockRestore();
    }
    expect(text("Letter")).toBe("by its id");
    let renames = 0;
    refuses((call) => (call.op === OP.volumeRename && ++renames === 2 ? AFP.accessDenied : null));
    expect(await code(replace(large))).toBe("EACCES");
    // The old one aside, the new one refused, the old one back.
    expect(renames).toBe(3);
    // The connection is as good as gone while the two change places: the old one
    // is left under a name that says what it is, and the new one gets its place at
    // the next visit. The folder is tried again first, after that refusal.
    renames = 0;
    refuses((call) => (call.op === OP.volumeRename && ++renames > 2 ? AFP.accessDenied : null));
    expect(await code(replace(large))).toBe("EIO");
    host.override = null;
    expect(host.find(1, "Letter")).toBeNull();
    expect(text("Letter (old copy)")).toBe("by its id");
    await fs.unmountVolume("Quadra 650", "/Apple Extras");
    notices.length = 0;
    expect(await fs.mountVolume("Quadra 650", "/Apple Extras")).toMatchObject({ ok: true });
    expect(host.find(1, "Letter")?.data.length).toBe(BIG.length);
    expect(host.find(1, "Letter")?.rsrc).toEqual(RSRC);
    expect(text("Letter (old copy)")).toBe("by its id");
    expect(notices.join()).toContain("What it was before is “Letter (old copy)”");
    await fs.remove(`${at}/Letter`);
    await fs.move(`${at}/Letter (old copy)`, `${at}/Letter`);
    before.id = ((await fs.stat(`${at}/Letter`)) as { id: string }).id;
    expect(names()).toEqual([]);

    // Less of it is there than was sent.
    refuses((call) => {
      if (call.op !== OP.forkClose) return null;
      const passing = [...(host.volumes.get(1)?.values() ?? [])].find((n) =>
        n.name.startsWith("~yore"),
      );
      if (passing?.data.length) passing.data = passing.data.slice(0, -1);
      return null;
    });
    expect(await code(replace(large))).toBe("EIO");
    host.override = null;
    expect(text("Letter")).toBe("by its id");
    expect(await fs.stat(`${at}/Letter`)).toMatchObject({ id: before.id });
    expect(host.find(1, "New")).toBeNull();
    expect(names()).toEqual([]);

    // A growing file, and one that is added to.
    const ask = { size: null, record: { type: "file" } };
    const grows = required(await fs.openWriter?.(`${at}/Log.txt`, { ...ask, append: false }), "it");
    await grows.write(new TextEncoder().encode("one "));
    await grows.write(new TextEncoder().encode("two three"));
    await grows.truncate?.(7);
    expect(await grows.finish()).toMatchObject({ name: "Log.txt", size: 7, macType: "TEXT" });
    const more = required(await fs.openWriter?.(`${at}/Log.txt`, { ...ask, append: true }), "it");
    await more.write(new TextEncoder().encode(" more"));
    await more.finish();
    expect(text("Log.txt")).toBe("one two more");

    // Where nothing may be renamed, as is found out once on a visit, a new file is
    // written at its place, and none is replaced.
    await fs.unmountVolume("Quadra 650", "/Apple Extras");
    expect(await fs.mountVolume("Quadra 650", "/Apple Extras")).toMatchObject({ ok: true });
    refuses((call) => (call.op === OP.volumeRename ? AFP.accessDenied : null));
    await fs.write(`${at}/Dropped`, {
      blob: new Blob(["words"]),
      macType: "WDBN",
      macCreator: "MSWD",
    });
    expect(text("Dropped")).toBe("words");
    expect(await code(replace(large))).toBe("EACCES");
    expect(text("Letter")).toBe("by its id");
    // An application has all of it in its resource fork, and is not empty.
    const app = required(host.find(1, "SimpleText"), "SimpleText");
    const forks = { rsrc: new Blob([RSRC.slice(0, 100)]) };
    for (const its of [{ blob: new Blob(["words"]), forks }, { blob: new Blob(["words"]) }])
      expect(await code(fs.write(`${at}/SimpleText`, its))).toBe("EACCES");
    expect([app.data.length, app.rsrc]).toEqual([0, RSRC]);
    const dropped = required(host.find(1, "Dropped"), "Dropped");
    expect(String.fromCharCode(...dropped.finderInfo.subarray(0, 8))).toBe("WDBNMSWD");
    writes = 0;
    refuses((call) =>
      call.op === OP.volumeRename
        ? AFP.accessDenied
        : call.op === OP.forkWrite && ++writes > 3
          ? AFP.diskFull
          : null,
    );
    expect(await code(fs.write(`${at}/Part`, { blob: large }))).toBe("ENOSPC");
    host.override = null;
    expect(host.find(1, "Part")).toBeNull();
    expect(names()).toEqual([]);
    // It is tried again after the next visit.
    await fs.unmountVolume("Quadra 650", "/Apple Extras");
    expect(await fs.mountVolume("Quadra 650", "/Apple Extras")).toMatchObject({ ok: true });

    // One that is given up takes nobody else's file of that name with it.
    for (const ends of ["drop", "finish"] as const) {
      const mine = required(await fs.openWriter?.(`${at}/Two`, { ...ask, append: false }), "it");
      await mine.write(new TextEncoder().encode("half"));
      await fs.write(`${at}/Two`, { type: "file", blob: new Blob(["theirs, whole"]) });
      if (ends === "finish") expect(await code(mine.finish())).toBe("EEXIST");
      await mine.drop();
      expect(text("Two")).toBe("theirs, whole");
      expect(names()).toEqual([]);
      await fs.remove(`${at}/Two`);
    }
    await fs.remove(`${at}/Letter`);
    await fs.remove(`${at}/Log.txt`);
  }, 60_000);

  test("a classic application keeps its resource fork and codes through a copy out and back", async () => {
    const at = "/Quadra 650/Apple Extras";
    const out = (await fs.stat(`${at}/SimpleText`)) as Record<string, unknown>;
    const fork = await fs.readFork(`${at}/SimpleText`, "rsrc");
    // What vfs.copy writes on the way back in: the record, its fork as bytes.
    const { forkLengths: _f, id: _i, path: _p, ...payload } = out;
    await fs.write(`${at}/SimpleText copy`, {
      ...payload,
      blob: new Blob([]),
      forks: { rsrc: fork },
    });
    const back = required(host.find(1, "SimpleText copy"), "SimpleText copy");
    expect(back.rsrc).toEqual(RSRC);
    expect(String.fromCharCode(...back.finderInfo.subarray(0, 8))).toBe("APPLttxt");
  }, 60_000);

  test("a read-only volume is not writable; a volume password is asked, refused, then mounts", async () => {
    expect(await fs.mountVolume("Quadra 650", "/Infinite HD")).toMatchObject({ ok: true });
    await fs.list("/Quadra 650/Infinite HD");
    expect(fs.isWritablePath("/Quadra 650/Infinite HD/New.txt")).toBe(false);
    await rejects(fs.write("/Quadra 650/Infinite HD/New.txt", { body: "x" }), (err: unknown) => {
      expect(err).toMatchObject({ code: "EROFS" });
      return true;
    });
    const asked: (string | null)[] = [];
    const answers = ["wrong", "ledger"];
    const m = await fs.mountVolume("Quadra 650", "/Payroll", {
      ask: (request) => {
        asked.push(request.refused);
        const password = required(answers.shift(), "password");
        return Promise.resolve({ method: "password", password });
      },
    });
    expect(m).toMatchObject({ ok: true });
    expect(asked).toEqual([null, "That is not the volume's password."]);
    expect(await (await fs.readBlob("/Quadra 650/Payroll/March.txt")).text()).toBe("Totals only.");
  }, 60_000);

  test("Eject: unmounting the last volume logs out", async () => {
    for (const v of ["/Apple Extras", "/Infinite HD", "/Payroll"])
      await fs.unmountVolume("Quadra 650", v);
    expect(required(fs.hostAt("Quadra 650"), "Quadra 650").state).toBe("available");
    const sessions = await yore.pump.request(OP.clientSessions);
    // The handle is released: no session is listed.
    const r = new RecordReader(sessions.payload);
    const listed = Array.from({ length: r.u16() }, () => {
      const handle = r.u32();
      const state = r.u8();
      r.u16();
      r.u8();
      r.u8();
      return { handle, state, server: r.str() };
    });
    expect(listed).toEqual([]);
  }, 30_000);
});

describe("registered users", () => {
  test("each password UAM the server offers logs in", async () => {
    const info = source.dump() as { key: string; afp: { socket: number } }[];
    const first = required(info[0], "first mac");
    const [net, node] = first.key.split(".").map(Number) as [number, number];
    for (const uam of [UAM.cleartext, UAM.randnum, UAM.twoWay] as const) {
      const access: StationAccess = {
        request: async (op, payload) => {
          const r = await yore.pump.request(op, payload);
          return { status: r.status, payload: r.payload };
        },
        serverAddress: () => null,
      };
      const session = await AfpSession.connect(access, { net, node, socket: first.afp.socket });
      await session.login(uam, "alice", new TextEncoder().encode(PASSWORD));
      expect((await session.volumes()).length).toBe(3);
      await session.disconnect();
    }
  }, 60_000);

  test("a wrong password is refused with the name kept; the right one connects; nothing is logged", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      spyOn(console, m),
    );
    try {
      const refusals: (string | null)[] = [];
      const users: (string | null)[] = [];
      const answers = [alice("nope"), alice()];
      const c = await fs.connect("Quadra 650", {
        signInAs: true,
        ask: (request) => {
          refusals.push(request.refused);
          users.push(request.user);
          return Promise.resolve(answers.shift() ?? null);
        },
      });
      expect(c).toEqual({ ok: true });
      expect(refusals).toEqual([null, "The name or password is not correct."]);
      expect(users).toEqual([null, "alice"]);
      await fs.disconnect("Quadra 650");
      const logged = JSON.stringify([
        spies.flatMap((s) => s.mock.calls),
        engineLines,
        source.dump(),
      ]);
      expect(logged).not.toContain(PASSWORD);
      expect(logged).not.toContain("nope");
    } finally {
      for (const s of spies) s.mockRestore();
    }
  }, 60_000);

  test("guests refused: the sheet says so", async () => {
    await mac.pump.request(OP.serverStop);
    expect((await start({ guests: false })).status).toBe(0);
    await source.refresh();
    await source.refresh();
    // Connecting asks the server what it offers now: no guests any more.
    const c = await fs.connect("Quadra 650", { credentials: guest });
    expect(c).toEqual({ needs: "sign-in", methods: ["password"] });
    expect(required(fs.hostAt("Quadra 650"), "Quadra 650").signIn).toEqual(["password"]);
    await mac.pump.request(OP.serverStop);
    expect((await start({ guests: true })).status).toBe(0);
    await source.refresh();
    await source.refresh();
  }, 60_000);
});

describe("the Mac going away", () => {
  test("a shutdown warning is a notice; the session ending unmounts with one notice and leaves the host available", async () => {
    expect(
      await fs.mountVolume("Quadra 650", "/Apple Extras", { credentials: guest }),
    ).toMatchObject({ ok: true });
    notices.length = 0;
    // serverStop with a grace answers only when the grace ends (120 s → 2 minutes).
    const graceful = mac.pump.request(
      OP.serverStop,
      new RecordWriter().u32(120).str("Back at noon.").done(),
    );
    const until = Date.now() + 20_000;
    while (!notices.length && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    expect(notices[0]).toMatch(/^Quadra 650 is shutting down in 2 minutes\. “Back at noon\.”$/);
    // End the grace now: the sessions close.
    await mac.pump.request(OP.serverStop);
    await graceful;
    while (fs.mountedVolumes().length && Date.now() < until + 20_000)
      await new Promise((r) => setTimeout(r, 50));
    expect(fs.mountedVolumes()).toEqual([]);
    expect(required(fs.hostAt("Quadra 650"), "Quadra 650").state).toBe("available");
    expect(notices.filter((n) => n.includes("closed the connection"))).toHaveLength(1);
    expect((await start({ guests: true })).status).toBe(0);
  }, 60_000);

  test("the station stopping closes the session; then the hosts are gone", async () => {
    await fs.mountVolume("Quadra 650", "/Apple Extras", { credentials: guest });
    await source.stopping(true);
    source.down("test");
    expect(fs.hostStatuses()).toEqual([]);
  }, 60_000);
});
