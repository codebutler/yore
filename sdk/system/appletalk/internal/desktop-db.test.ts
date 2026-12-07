import { describe, expect, test } from "bun:test";
import { DesktopDb, MAX_COMMENT_BYTES, MAX_ICON_BYTES, type DesktopDbStorage } from "./desktop-db.ts";
import { memoryVfs } from "./memory-vfs.fixture.ts";
import { AFP, OP, RecordReader, RecordWriter, VOLUME_FLAG, decodeRecord } from "./records.ts";
import { VolumeHost, volumeSpecs } from "./volumes.ts";

function memoryStorage(): DesktopDbStorage & { raw: string | null; saves: number } {
  const store = {
    raw: null as string | null,
    saves: 0,
    load() {
      return Promise.resolve(store.raw);
    },
    save(json: string) {
      store.raw = json;
      store.saves++;
      return Promise.resolve();
    },
  };
  return store;
}

function fourCC(s: string): number {
  return (
    ((s.charCodeAt(0) & 0xff) << 24) |
    ((s.charCodeAt(1) & 0xff) << 16) |
    ((s.charCodeAt(2) & 0xff) << 8) |
    (s.charCodeAt(3) & 0xff)
  ) >>> 0;
}

async function call(host: VolumeHost, op: number, payload: Uint8Array) {
  return decodeRecord(await host.handle({ id: 1, op, flags: 0, status: 0, payload }));
}

describe("persistent Desktop DB (FPOpenDT / dt* 0x50–0x57)", () => {
  test("encodeServerStart sets VOLUME_FLAG.hostsDesktop only when requested", () => {
    const specs = volumeSpecs(["/Shared"], () => true, "/Home");
    const readFlags = (buf: Uint8Array) => {
      const r = new RecordReader(buf);
      r.str(); // name
      expect(r.u16()).toBe(1);
      r.u16(); // volumeID
      return r.u8();
    };
    expect(readFlags(VolumeHost.encodeServerStart("Yore", specs)) & VOLUME_FLAG.hostsDesktop).toBe(
      0,
    );
    expect(
      readFlags(VolumeHost.encodeServerStart("Yore", specs, { hostsDesktop: true })) &
        VOLUME_FLAG.hostsDesktop,
    ).toBe(VOLUME_FLAG.hostsDesktop);
  });

  test("declines dt* calls with CallNotSupported when no DesktopDb is attached", async () => {
    const vfs = memoryVfs({ "/Home/Shared": null });
    const host = new VolumeHost({
      vfs,
      volumes: volumeSpecs(["/Shared"], () => true, "/Home"),
      warn: () => {},
    });
    const res = await call(
      host,
      OP.dtGetIcon,
      new RecordWriter().u16(1).u32(fourCC("ttxt")).u32(fourCC("TEXT")).u8(1).done(),
    );
    expect(res.status).toBe(AFP.callNotSupported);
    await host.close();
  });

  test("icons: add, fetch, enumerate by index, reject size mismatch and oversize, persist across restarts", async () => {
    const vfs = memoryVfs({ "/Home/Shared": null });
    const storage = memoryStorage();
    const specs = volumeSpecs(["/Shared"], () => true, "/Home");

    const db1 = new DesktopDb({ storage, debounceMs: 0 });
    const host1 = new VolumeHost({ vfs, volumes: specs, desktopDb: db1, warn: () => {} });

    const creator = fourCC("ttxt");
    const typeText = fourCC("TEXT");
    const typeAppl = fourCC("APPL");
    const bitmap1 = Uint8Array.from({ length: 128 }, (_, i) => i & 0xff);
    const bitmap2 = Uint8Array.from({ length: 256 }, (_, i) => (255 - i) & 0xff);

    // Missing icon -> itemNotFound (-5012)
    expect(
      (
        await call(
          host1,
          OP.dtGetIcon,
          new RecordWriter().u16(1).u32(creator).u32(typeText).u8(1).done(),
        )
      ).status,
    ).toBe(AFP.itemNotFound);

    // Add two icons for creator "ttxt"
    expect(
      (
        await call(
          host1,
          OP.dtAddIcon,
          new RecordWriter()
            .u16(1)
            .u32(creator)
            .u32(typeText)
            .u8(1)
            .u32(0x11223344)
            .bytes(bitmap1)
            .done(),
        )
      ).status,
    ).toBe(0);
    expect(
      (
        await call(
          host1,
          OP.dtAddIcon,
          new RecordWriter()
            .u16(1)
            .u32(creator)
            .u32(typeAppl)
            .u8(4)
            .u32(0x55667788)
            .bytes(bitmap2)
            .done(),
        )
      ).status,
    ).toBe(0);

    // Same key with different size -> iconTypeError (-5030)
    expect(
      (
        await call(
          host1,
          OP.dtAddIcon,
          new RecordWriter()
            .u16(1)
            .u32(creator)
            .u32(typeText)
            .u8(1)
            .u32(0)
            .bytes(new Uint8Array(64))
            .done(),
        )
      ).status,
    ).toBe(AFP.iconTypeError);

    // Oversize icon (> 4096 B) -> paramErr
    expect(
      (
        await call(
          host1,
          OP.dtAddIcon,
          new RecordWriter()
            .u16(1)
            .u32(creator)
            .u32(fourCC("PICT"))
            .u8(1)
            .u32(0)
            .bytes(new Uint8Array(MAX_ICON_BYTES + 1))
            .done(),
        )
      ).status,
    ).toBe(AFP.paramErr);

    await host1.close();
    expect(storage.raw).not.toBeNull();

    // Fresh DesktopDb + fresh VolumeHost reads the persisted icons back
    const db2 = new DesktopDb({ storage, debounceMs: 0 });
    const host2 = new VolumeHost({ vfs, volumes: specs, desktopDb: db2, warn: () => {} });

    const got = await call(
      host2,
      OP.dtGetIcon,
      new RecordWriter().u16(1).u32(creator).u32(typeText).u8(1).done(),
    );
    expect(got.status).toBe(0);
    const gr = new RecordReader(got.payload);
    expect(gr.u32()).toBe(0x11223344);
    expect(gr.rest()).toEqual(bitmap1);

    // dtGetIconInfo: sorted by (fileType, iconType), 1-based ("APPL" < "TEXT")
    const info1 = await call(
      host2,
      OP.dtGetIconInfo,
      new RecordWriter().u16(1).u32(creator).u16(1).done(),
    );
    expect(info1.status).toBe(0);
    const r1 = new RecordReader(info1.payload);
    expect(r1.u32()).toBe(0x55667788);
    expect(r1.u32()).toBe(typeAppl);
    expect(r1.u8()).toBe(4);
    expect(r1.u16()).toBe(256);

    const info2 = await call(
      host2,
      OP.dtGetIconInfo,
      new RecordWriter().u16(1).u32(creator).u16(2).done(),
    );
    expect(info2.status).toBe(0);
    const r2 = new RecordReader(info2.payload);
    expect(r2.u32()).toBe(0x11223344);
    expect(r2.u32()).toBe(typeText);
    expect(r2.u8()).toBe(1);
    expect(r2.u16()).toBe(128);

    // Out-of-range index -> itemNotFound
    expect(
      (
        await call(
          host2,
          OP.dtGetIconInfo,
          new RecordWriter().u16(1).u32(creator).u16(3).done(),
        )
      ).status,
    ).toBe(AFP.itemNotFound);
    await host2.close();
  });

  test("APPL mappings survive restart and rename, remove cleanly, and prune when hidden", async () => {
    const vfs = memoryVfs({
      "/Home/Shared/Apps/SimpleText": "bin",
      "/Home/Shared/Apps/Backup": "bin2",
    });
    const storage = memoryStorage();
    const specs = volumeSpecs(["/Shared"], () => true, "/Home");
    const creator = fourCC("ttxt");

    const host1 = new VolumeHost({
      vfs,
      volumes: specs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });

    const appsInfo = await call(
      host1,
      OP.volumeGetInfo,
      new RecordWriter().u16(1).u32(2).str("Apps").done(),
    );
    expect(appsInfo.status).toBe(0);
    const appsCnid = new RecordReader(appsInfo.payload).u32();

    expect(
      (
        await call(
          host1,
          OP.dtAddAppl,
          new RecordWriter().u16(1).u32(creator).u32(0x42).u32(appsCnid).str("SimpleText").done(),
        )
      ).status,
    ).toBe(0);
    expect(
      (
        await call(
          host1,
          OP.dtAddAppl,
          new RecordWriter().u16(1).u32(creator).u32(0x99).u32(appsCnid).str("Backup").done(),
        )
      ).status,
    ).toBe(0);
    // Remove Backup; second remove answers itemNotFound
    expect(
      (
        await call(
          host1,
          OP.dtRemoveAppl,
          new RecordWriter().u16(1).u32(creator).u32(appsCnid).str("Backup").done(),
        )
      ).status,
    ).toBe(0);
    expect(
      (
        await call(
          host1,
          OP.dtRemoveAppl,
          new RecordWriter().u16(1).u32(creator).u32(appsCnid).str("Backup").done(),
        )
      ).status,
    ).toBe(AFP.itemNotFound);
    await host1.close();

    // Rename SimpleText in place on the host VFS, then restart with fresh VolumeHost + DesktopDb
    await vfs.rename("/Home/Shared/Apps/SimpleText", "/Home/Shared/Apps/SimpleText 1.3");
    const host2 = new VolumeHost({
      vfs,
      volumes: specs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });

    const got = await call(
      host2,
      OP.dtGetAppl,
      new RecordWriter().u16(1).u32(creator).u16(1).done(),
    );
    expect(got.status).toBe(0);
    const gr = new RecordReader(got.payload);
    expect(gr.u32()).toBe(0x42);
    const resolvedDir = gr.u32();
    const resolvedName = gr.str();
    expect(resolvedDir).toBeGreaterThanOrEqual(16);
    expect(resolvedName).toBe("SimpleText 1.3");

    // Hide the app -> dtGetAppl prunes it and answers itemNotFound
    const rec = vfs.records.get("/Home/Shared/Apps/SimpleText 1.3");
    if (rec) rec.hidden = true;
    expect(
      (
        await call(
          host2,
          OP.dtGetAppl,
          new RecordWriter().u16(1).u32(creator).u16(1).done(),
        )
      ).status,
    ).toBe(AFP.itemNotFound);
    await host2.close();
  });

  test("comments: lossless MacRoman bytes persist across restart and clean up on removal or delete", async () => {
    const vfs = memoryVfs({ "/Home/Shared/Read Me": "hello" });
    const storage = memoryStorage();
    const specs = volumeSpecs(["/Shared"], () => true, "/Home");

    const host1 = new VolumeHost({
      vfs,
      volumes: specs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });
    const info = await call(
      host1,
      OP.volumeGetInfo,
      new RecordWriter().u16(1).u32(2).str("Read Me").done(),
    );
    const fileCnid = new RecordReader(info.payload).u32();

    // Raw MacRoman bytes ("Caf\x8e" where 0x8e = é in MacRoman)
    const comment = Uint8Array.from([0x43, 0x61, 0x66, 0x8e]);
    expect(
      (
        await call(
          host1,
          OP.dtSetComment,
          new RecordWriter().u16(1).u32(fileCnid).bytes(comment).done(),
        )
      ).status,
    ).toBe(0);

    // Over-limit comment (> 199 bytes) -> paramErr
    expect(
      (
        await call(
          host1,
          OP.dtSetComment,
          new RecordWriter()
            .u16(1)
            .u32(fileCnid)
            .bytes(new Uint8Array(MAX_COMMENT_BYTES + 1).fill(0x41))
            .done(),
        )
      ).status,
    ).toBe(AFP.paramErr);
    await host1.close();

    // Fresh server reads the exact comment bytes back
    const host2 = new VolumeHost({
      vfs,
      volumes: specs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });
    const info2 = await call(
      host2,
      OP.volumeGetInfo,
      new RecordWriter().u16(1).u32(2).str("Read Me").done(),
    );
    const fileCnid2 = new RecordReader(info2.payload).u32();

    const got = await call(host2, OP.dtGetComment, new RecordWriter().u16(1).u32(fileCnid2).done());
    expect(got.status).toBe(0);
    expect(got.payload).toEqual(comment);

    // Empty bytes removes comment; second removal answers itemNotFound (-5012)
    expect(
      (await call(host2, OP.dtSetComment, new RecordWriter().u16(1).u32(fileCnid2).done())).status,
    ).toBe(0);
    expect(
      (await call(host2, OP.dtSetComment, new RecordWriter().u16(1).u32(fileCnid2).done())).status,
    ).toBe(AFP.itemNotFound);
    expect(
      (await call(host2, OP.dtGetComment, new RecordWriter().u16(1).u32(fileCnid2).done())).status,
    ).toBe(AFP.itemNotFound);

    // A Mac-created file with a comment cleans up its comment when deleted
    expect(
      (
        await call(
          host2,
          OP.volumeCreateFile,
          new RecordWriter().u16(1).u32(2).str("Dropped").done(),
        )
      ).status,
    ).toBe(0);
    const droppedCnid = new RecordReader(
      (
        await call(
          host2,
          OP.volumeGetInfo,
          new RecordWriter().u16(1).u32(2).str("Dropped").done(),
        )
      ).payload,
    ).u32();
    const droppedId = vfs.records.get("/Home/Shared/Dropped")?.id ?? "";
    expect(
      (
        await call(
          host2,
          OP.dtSetComment,
          new RecordWriter()
            .u16(1)
            .u32(droppedCnid)
            .bytes(new TextEncoder().encode("bye"))
            .done(),
        )
      ).status,
    ).toBe(0);
    expect(
      (
        await call(
          host2,
          OP.volumeDelete,
          new RecordWriter().u16(1).u32(2).str("Dropped").done(),
        )
      ).status,
    ).toBe(0);
    await host2.close();

    // Verify comment for the deleted record was pruned from persisted storage
    const dbCheck = new DesktopDb({ storage, debounceMs: 0 });
    const volKey = vfs.records.get("/Home/Shared")?.id ?? "/Home/Shared";
    expect(await dbCheck.getComment(volKey, droppedId)).toBeNull();
  });

  test("read-only volume refuses mutating dt* ops with volLocked while allowing reads", async () => {
    const vfs = memoryVfs({ "/Home/Shared/Doc": "data" });
    const storage = memoryStorage();
    const rwSpecs = volumeSpecs(["/Shared"], () => true, "/Home");
    const roSpecs = volumeSpecs(["/Shared"], () => false, "/Home");

    // Seed comment while writable
    const host1 = new VolumeHost({
      vfs,
      volumes: rwSpecs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });
    const cnid1 = new RecordReader(
      (
        await call(
          host1,
          OP.volumeGetInfo,
          new RecordWriter().u16(1).u32(2).str("Doc").done(),
        )
      ).payload,
    ).u32();
    await call(
      host1,
      OP.dtSetComment,
      new RecordWriter().u16(1).u32(cnid1).bytes(new TextEncoder().encode("note")).done(),
    );
    await host1.close();

    // Serve read-only
    const host2 = new VolumeHost({
      vfs,
      volumes: roSpecs,
      desktopDb: new DesktopDb({ storage, debounceMs: 0 }),
      warn: () => {},
    });
    const cnid2 = new RecordReader(
      (
        await call(
          host2,
          OP.volumeGetInfo,
          new RecordWriter().u16(1).u32(2).str("Doc").done(),
        )
      ).payload,
    ).u32();

    // Read succeeds
    const got = await call(host2, OP.dtGetComment, new RecordWriter().u16(1).u32(cnid2).done());
    expect(got.status).toBe(0);
    expect(new TextDecoder().decode(got.payload)).toBe("note");

    // Mutating ops refused with volLocked
    expect(
      (
        await call(
          host2,
          OP.dtSetComment,
          new RecordWriter().u16(1).u32(cnid2).bytes(new TextEncoder().encode("edit")).done(),
        )
      ).status,
    ).toBe(AFP.volLocked);
    expect(
      (
        await call(
          host2,
          OP.dtAddIcon,
          new RecordWriter()
            .u16(1)
            .u32(fourCC("ttxt"))
            .u32(fourCC("TEXT"))
            .u8(1)
            .u32(0)
            .bytes(new Uint8Array(32))
            .done(),
        )
      ).status,
    ).toBe(AFP.volLocked);
    await host2.close();
  });
});
