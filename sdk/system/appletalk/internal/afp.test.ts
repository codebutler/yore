// The AFP client's pure parts and the source over a hostile or odd server,
// with no wasm: a double of the station answers each op with records it
// builds (counts that lie, endless pages, a skewed clock, Mac names with
// "/" — what the engine's own server cannot be made to send).

import { rejects } from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { required } from "../../../std/testing/required.ts";
import {
  AfpSession,
  bestPasswordUam,
  finderFields,
  UAM,
  uamCode,
  userAccess,
  USER_ACCESS,
  withFinderFields,
  type StationRequests,
} from "./afp.ts";
import { macNameForSegment, macRomanBytes, segmentForMacName } from "./names.ts";
import {
  afpDateToMs,
  AppleTalkNeighbors,
  MAX_LISTING,
  mimeForMacFile,
  msToAfpDate,
} from "./neighbors-source.ts";
import { OP, RecordReader, RecordWriter } from "./records.ts";

describe("UAMs", () => {
  test("names match as a System 7.5 Mac spells them; the strongest login wins", () => {
    expect(uamCode("Cleartxt passwrd")).toBe(UAM.cleartext);
    expect(uamCode("Randnum exchange")).toBe(UAM.randnum);
    expect(uamCode("2-Way Randnum exchange")).toBe(UAM.twoWay);
    expect(uamCode("No User Authent")).toBe(UAM.guest);
    expect(uamCode("Kerberos")).toBeNull();
    const mac = [
      "No User Authent",
      "Cleartxt passwrd",
      "Randnum exchange",
      "2-Way Randnum exchange",
    ];
    expect(bestPasswordUam(mac)).toBe(UAM.twoWay);
    expect(bestPasswordUam(["Cleartxt passwrd", "Randnum exchange"])).toBe(UAM.randnum);
    expect(bestPasswordUam(["No User Authent", "Cleartxt passwrd"])).toBe(UAM.cleartext);
    expect(bestPasswordUam(["No User Authent"])).toBeNull();
  });
});

describe("names, rights, dates, Finder info", () => {
  test("a Mac name with '/' is one segment with ':', and back; what a Mac cannot hold is refused", () => {
    expect(segmentForMacName("Notes 1/2")).toBe("Notes 1:2");
    expect(macNameForSegment("Notes 1:2")).toBe("Notes 1/2");
    expect(macNameForSegment(segmentForMacName("Café/Menu"))).toBe("Café/Menu");
    expect(macNameForSegment("日本語")).toBeNull();
    expect(macNameForSegment("x".repeat(32))).toBeNull();
    expect(macNameForSegment("x".repeat(31))).toBe("x".repeat(31));
    expect(macRomanBytes("é")).toEqual(Uint8Array.of(0x8e));
    expect(macRomanBytes("🚀")).toBeNull();
  });

  test("the user-access byte is the high byte of the access rights", () => {
    expect(userAccess(0x87070707) & USER_ACCESS.write).toBeTruthy();
    // A guest who may see but not change (a System 7 folder, Everyone: see
    // folders + see files): no write.
    expect(userAccess(0x03070303) & USER_ACCESS.write).toBe(0);
  });

  test("dates follow the server's clock: an hour fast is corrected", () => {
    const at = { serverTime: 1_000_000 + 3600, localMs: 5_000_000_000 };
    expect(afpDateToMs(1_000_000 + 3600 - 60, at)).toBe(5_000_000_000 - 60_000);
    expect(msToAfpDate(5_000_000_000 - 60_000, at)).toBe(1_000_000 + 3600 - 60);
    expect(afpDateToMs(-0x80000000, at)).toBeNull();
  });

  test("Finder info: type, creator and flags read and set, the rest kept", () => {
    const info = new Uint8Array(32).fill(7);
    const set = withFinderFields(info, {
      macType: "TEXT",
      macCreator: "ttxt",
      finderFlags: 0x4000,
    });
    expect(finderFields(set)).toEqual({ macType: "TEXT", macCreator: "ttxt", finderFlags: 0x4000 });
    expect(set[20]).toBe(7);
    expect(mimeForMacFile("Read Me", "TEXT")).toBe("text/plain");
    expect(mimeForMacFile("photo.jpg", "????")).toBe("image/jpeg");
  });
});

/** An entry as the module encodes it (Embed/README.md "Entry"). */
function entry(
  w: RecordWriter,
  e: {
    id: number;
    name: string;
    dir?: boolean;
    modified?: number;
    rights?: number;
    type?: string;
    rsrc?: number;
  },
) {
  const fi = new Uint8Array(32);
  if (e.type) for (let i = 0; i < 8; i++) fi[i] = e.type.charCodeAt(i);
  w.u32(e.id)
    .u32(2)
    .u8(e.dir ? 1 : 0)
    .u16(0);
  const i32 = (v: number) => w.u32(v >>> 0);
  i32(0);
  i32(e.modified ?? 0);
  i32(-0x80000000);
  w.bytes(fi)
    .u32(e.dir ? 0 : 5)
    .u32(e.rsrc ?? 0)
    .u16(0)
    .u32(0)
    .u32(0)
    .u32(e.rights ?? 0)
    .str(e.name);
}

/** A station double for one Mac at 65280.9: answers ops with `pages`. */
function fakeMac(opts: {
  serverTime?: number;
  page?: (start: number) => Uint8Array | null;
  info?: Uint8Array;
}) {
  const ops: number[] = [];
  const station: StationRequests = {
    request(op, payload = new Uint8Array(0)) {
      ops.push(op);
      const ok = (p: Uint8Array) => Promise.resolve({ status: 0, payload: p });
      switch (op) {
        case OP.discover: {
          const type = new RecordReader(payload.subarray(4)).str();
          const w = new RecordWriter().u16(1).str("Mac/II").str(type).str("*").u16(65280).u8(9);
          return ok(w.u8(type === "AFPServer" ? 252 : 4).done());
        }
        case OP.clientServerInfo:
        case OP.clientConnect: {
          const w = new RecordWriter();
          if (op === OP.clientConnect) w.u32(5);
          w.str("Mac/II").str("Macintosh").u8(1).str("AFPVersion 2.1").u8(1).str("No User Authent");
          return ok(w.done());
        }
        case OP.clientLogin:
          return ok(new Uint8Array(0));
        case OP.clientVolumes:
          return ok(new RecordWriter().u16(1).u8(0).str("HD").done());
        case OP.clientOpenVolumeRef:
          return ok(
            new RecordWriter()
              .u16(1)
              .u16(0)
              .u16(2)
              .u32(0)
              .u32(0)
              .u32(0)
              .u32(1_000_000)
              .u32(2_000_000)
              .u32((opts.serverTime ?? 800_000_000) >>> 0)
              .done(),
          );
        case OP.clientGetInfo: {
          const w = new RecordWriter();
          entry(w, { id: 2, name: "HD", dir: true, rights: 0x87070707 });
          return ok(w.done());
        }
        case OP.clientEnumerate: {
          // u32 handle, u16 volume, u32 dir, str name, u16 start index.
          const r = new RecordReader(payload.subarray(10));
          r.str();
          const page = opts.page?.(r.u16());
          return page ? ok(page) : Promise.resolve({ status: -5018, payload: new Uint8Array(0) });
        }
        default:
          return ok(new Uint8Array(0));
      }
    },
  };
  return { station, ops };
}

async function mounted(opts: Parameters<typeof fakeMac>[0], now = () => 10_000_000_000) {
  const { station, ops } = fakeMac(opts);
  const source = new AppleTalkNeighbors({
    timers: { setTimeout: () => 0, clearTimeout: () => {} },
    now,
  });
  source.up({ ...station, serverAddress: () => null });
  await source.refresh();
  const host = required(source.hosts()[0], "host");
  expect(await source.connect(host.id, { method: "guest" })).toEqual({ ok: true });
  expect(await source.mountVolume(host.id, "HD")).toEqual({ ok: true });
  return { source, ops, host };
}

describe("an odd or hostile server", () => {
  test("a Mac name with '/' is listed with ':'", async () => {
    const { source, host } = await mounted({
      page: (start) => {
        if (start > 1) return null;
        const w = new RecordWriter().u16(1);
        entry(w, { id: 30, name: "Notes 1/2", type: "TEXTttxt" });
        return w.done();
      },
    });
    expect(host.name).toBe("Mac:II");
    const rec = required((await source.list(host.id, "/HD"))[0], "rec");
    expect(rec).toMatchObject({ name: "Notes 1:2", path: "/HD/Notes 1:2", macType: "TEXT" });
    // Its id maps back to that path while it is remembered.
    expect(source.source.parseId(rec.id as string)).toEqual({
      host: host.id,
      remote: "/HD/Notes 1:2",
    });
  });

  test("dates are corrected by the server's clock offset", async () => {
    // The Mac's clock runs an hour fast: its "now" is 3600 s ahead.
    const local = 10_000_000_000;
    const serverNow = 800_000_000;
    const { source, host } = await mounted(
      {
        serverTime: serverNow + 3600,
        page: (start) => {
          if (start > 1) return null;
          const w = new RecordWriter().u16(1);
          entry(w, { id: 31, name: "Today", modified: serverNow + 3600 - 120 });
          return w.done();
        },
      },
      () => local,
    );
    const rec = required((await source.list(host.id, "/HD"))[0], "rec");
    expect(rec.modifiedAt).toBe(local - 120_000);
  });

  test("a count that lies is a bounded failure, not a hang or a giant allocation", async () => {
    const { source, host } = await mounted({
      page: () => new RecordWriter().u16(65535).done(), // says 65535, carries none
    });
    await rejects(source.list(host.id, "/HD"));
    // The session is still usable.
    expect(source.isWritablePath("/HD/x", host.id)).toBe(true);
  });

  test("a server that never stops paging is cut at MAX_LISTING entries", async () => {
    let id = 100;
    const { source, host } = await mounted({
      page: () => {
        const w = new RecordWriter().u16(64);
        for (let i = 0; i < 64; i++) entry(w, { id: id++, name: `f${String(id)}` });
        return w.done();
      },
    });
    const list = await source.list(host.id, "/HD");
    expect(list).toHaveLength(MAX_LISTING);
  });

  test("listing and browsing never open a session; only connect does", async () => {
    const { station, ops } = fakeMac({});
    const source = new AppleTalkNeighbors({
      timers: { setTimeout: () => 0, clearTimeout: () => {} },
    });
    source.up({ ...station, serverAddress: () => null });
    await source.refresh();
    const host = required(source.hosts()[0], "host");
    source.source.browse?.();
    expect(await source.volumes(host.id)).toEqual([]);
    expect(await source.stat(host.id, "/HD/x")).toBeNull();
    await rejects(source.list(host.id, "/HD"), (err: unknown) => {
      expect(err).toMatchObject({ code: "EOFFLINE" });
      return true;
    });
    expect(source.isWritablePath("/HD/x", host.id)).toBe(false);
    expect(ops.filter((op) => op !== OP.discover && op !== OP.clientServerInfo)).toEqual([]);
  });

  test("a full session queue refuses instead of growing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const station: StationRequests = {
      async request(op) {
        if (op === OP.clientConnect)
          return {
            status: 0,
            payload: new RecordWriter().u32(1).str("M").str("Mac").u8(0).u8(0).done(),
          };
        await gate;
        return { status: 0, payload: new RecordWriter().u16(0).done() };
      },
    };
    const session = await AfpSession.connect(station, { net: 1, node: 2, socket: 252 });
    const calls = Array.from({ length: 4 + 64 }, () => session.volumes());
    await rejects(session.volumes(), (err: unknown) => {
      expect(err).toMatchObject({ code: "EBUSY" });
      return true;
    });
    release();
    await Promise.all(calls);
  });
});
