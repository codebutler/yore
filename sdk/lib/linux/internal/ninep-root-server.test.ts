import { describe, expect, test } from "bun:test";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
  type MemoryByteTree,
  type MemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import {
  createOpfsTree,
  type OpfsWriter,
} from "../../../system/files/internal/backends/opfs-tree.ts";
import {
  createTreeUserFs,
  createTreeUserFsStorage,
} from "../../../system/files/internal/backends/tree-user-fs.ts";
import { createVfsInstance } from "../../../system/files/internal/vfs-instance.ts";
import {
  S_IFBLK,
  S_IFCHR,
  S_IFDIR,
  S_IFIFO,
  S_IFLNK,
  S_IFREG,
  S_IFSOCK,
  S_ISGID,
  S_ISUID,
  S_ISVTX,
  linuxDevMajor,
  linuxDevMinor,
} from "../../../system/files/internal/linux-posix.ts";
import {
  createLinuxRootFs,
  defaultLinuxRootCachePolicy,
  mountOptionsForCacheMode,
  resolveCacheMode,
  type LinuxRootCachePolicy,
} from "./linux-root-fs.ts";
import {
  P9,
  P9_AT_REMOVEDIR,
  P9_DOTL_O,
  P9_DOTL_VERSION,
  P9_DT,
  P9_ERRNO,
  P9_GETATTR,
  P9_LOCK_STATUS,
  P9_LOCK_TYPE,
  P9_NOFID,
  P9_SETATTR,
  P9_XATTR_CREATE,
  P9_XATTR_REPLACE,
  decodeP9,
  encodeP9,
  unpackP9Dirents,
  type P9Reply,
  type P9Request,
  type Rgetattr,
  type Rlerror,
  type Rread,
  type Rreadlink,
} from "./ninep-protocol.ts";
import { createNinePRootServer, type NinePRootServer } from "./ninep-root-server.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

interface Harness {
  tree: MemoryByteTree;
  meta: MemoryMetaStore;
  fs: ReturnType<typeof createLinuxRootFs>;
  server: NinePRootServer;
  clock: { now: number };
  rpc: (req: P9Request, cid?: number) => Promise<P9Reply>;
}

async function setup(cachePolicy?: LinuxRootCachePolicy): Promise<Harness> {
  const clock = { now: 1_700_000_000_000 };
  const tree = createMemoryByteTree({}, () => clock.now);
  const meta = createMemoryMetaStore();
  const fs = createLinuxRootFs({ tree, meta, cachePolicy, now: () => clock.now });
  await fs.init();
  const server = createNinePRootServer({ fs });
  let tagSeq = 1;
  const rpc = async (req: P9Request, cid = 0): Promise<P9Reply> => {
    const raw = await server.handle(encodeP9({ ...req, tag: req.tag ?? tagSeq++ }), cid);
    return decodeP9(raw) as P9Reply;
  };
  const ver = await rpc({ type: P9.Tversion, msize: 512 * 1024, version: P9_DOTL_VERSION });
  expect(ver.type).toBe(P9.Rversion);
  const att = await rpc({
    type: P9.Tattach,
    fid: 0,
    afid: P9_NOFID,
    uname: "root",
    aname: "/",
    n_uname: 0,
  });
  expect(att.type).toBe(P9.Rattach);
  return { tree, meta, fs, server, clock, rpc };
}

function expectErr(reply: P9Reply, ecode: number) {
  expect(reply.type).toBe(P9.Rlerror);
  expect((reply as Rlerror).ecode).toBe(ecode);
}

describe("worker-side 9P2000.L Linux root server", () => {
  test("creates files/dirs, preserves uid/gid/mode/suid/sgid/sticky/nanosecond times, and truncates", async () => {
    const { rpc, server, clock } = await setup();

    expect((await rpc({ type: P9.Tmkdir, dfid: 0, name: "etc", mode: 0o755, gid: 0 })).type).toBe(
      P9.Rmkdir,
    );
    expect((await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: ["etc"] })).type).toBe(P9.Rwalk);

    // Create file via Tlcreate
    const created = await rpc({
      type: P9.Tlcreate,
      fid: 1,
      name: "hosts",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    expect(created.type).toBe(P9.Rlcreate);

    const payload = enc.encode("127.0.0.1 localhost\n");
    const wr = await rpc({ type: P9.Twrite, fid: 1, offset: 0, data: payload });
    expect(wr.type).toBe(P9.Rwrite);
    if (wr.type === P9.Rwrite) expect(wr.count).toBe(payload.byteLength);

    // Sparse write past EOF zero-fills the gap
    const tail = enc.encode("END");
    await rpc({ type: P9.Twrite, fid: 1, offset: payload.byteLength + 4, data: tail });

    // Set uid, gid, SUID/SGID/sticky mode, and explicit nanosecond timestamps
    clock.now += 5000;
    const set = await rpc({
      type: P9.Tsetattr,
      fid: 1,
      valid:
        P9_SETATTR.MODE |
        P9_SETATTR.UID |
        P9_SETATTR.GID |
        P9_SETATTR.ATIME |
        P9_SETATTR.ATIME_SET |
        P9_SETATTR.MTIME |
        P9_SETATTR.MTIME_SET,
      mode: S_ISUID | S_ISGID | S_ISVTX | 0o750,
      uid: 1000,
      gid: 42,
      size: 0,
      atime_sec: 1_700_000_100,
      atime_nsec: 123_456_789,
      mtime_sec: 1_700_000_200,
      mtime_nsec: 987_654_321,
    });
    expect(set.type).toBe(P9.Rsetattr);

    expect((await rpc({ type: P9.Tfsync, fid: 1, datasync: 0 })).type).toBe(P9.Rfsync);

    const ga = (await rpc({
      type: P9.Tgetattr,
      fid: 1,
      request_mask: P9_GETATTR.ALL,
    })) as Rgetattr;
    expect(ga.type).toBe(P9.Rgetattr);
    expect(ga.mode).toBe(S_IFREG | S_ISUID | S_ISGID | S_ISVTX | 0o750);
    expect(ga.uid).toBe(1000);
    expect(ga.gid).toBe(42);
    expect(ga.nlink).toBe(1);
    expect(ga.size).toBe(payload.byteLength + 4 + tail.byteLength);
    expect(ga.atime_sec).toBe(1_700_000_100);
    expect(ga.atime_nsec).toBe(123_456_789);
    expect(ga.mtime_sec).toBe(1_700_000_200);
    expect(ga.mtime_nsec).toBe(987_654_321);

    // Read sparse gap and verify zeros
    const rd = (await rpc({
      type: P9.Tread,
      fid: 1,
      offset: payload.byteLength,
      count: 7,
    })) as Rread;
    expect(rd.data).toEqual(new Uint8Array([0, 0, 0, 0, 69, 78, 68]));

    // Truncate shrink
    await rpc({
      type: P9.Tsetattr,
      fid: 1,
      valid: P9_SETATTR.SIZE,
      mode: 0,
      uid: 0,
      gid: 0,
      size: payload.byteLength,
      atime_sec: 0,
      atime_nsec: 0,
      mtime_sec: 0,
      mtime_nsec: 0,
    });
    const afterTrunc = (await rpc({
      type: P9.Tread,
      fid: 1,
      offset: 0,
      count: 100,
    })) as Rread;
    expect(dec.decode(afterTrunc.data)).toBe("127.0.0.1 localhost\n");

    await rpc({ type: P9.Tclunk, fid: 1 });
    await server.dispose();
  });

  test("supports symlinks (raw target) and special files (FIFO, socket, char/block devices)", async () => {
    const { rpc, server, tree, meta } = await setup();

    await rpc({ type: P9.Tmkdir, dfid: 0, name: "dev", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: ["dev"] });

    // Symlink preserves raw POSIX target verbatim (both relative and absolute)
    expect(
      (await rpc({ type: P9.Tsymlink, fid: 1, name: "sh", symtgt: "../bin/busybox", gid: 0 })).type,
    ).toBe(P9.Rsymlink);
    await rpc({ type: P9.Twalk, fid: 1, newfid: 2, wnames: ["sh"] });
    const rl = await rpc({ type: P9.Treadlink, fid: 2 });
    expect(rl.type).toBe(P9.Rreadlink);
    if (rl.type === P9.Rreadlink) expect(rl.target).toBe("../bin/busybox");
    const symAttr = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(symAttr.mode).toBe(S_IFLNK | 0o777);
    expect(symAttr.size).toBe(enc.encode("../bin/busybox").byteLength);
    // O_NOFOLLOW on symlink returns ELOOP
    expectErr(await rpc({ type: P9.Tlopen, fid: 2, flags: P9_DOTL_O.NOFOLLOW }), P9_ERRNO.ELOOP);
    await rpc({ type: P9.Tclunk, fid: 2 });

    // Special files via Tmknod: char (/dev/null 1:3), block (/dev/sda 8:0), FIFO, socket
    expect(
      (
        await rpc({
          type: P9.Tmknod,
          dfid: 1,
          name: "null",
          mode: S_IFCHR | 0o666,
          major: 1,
          minor: 3,
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rmknod);
    expect(
      (
        await rpc({
          type: P9.Tmknod,
          dfid: 1,
          name: "sda",
          mode: S_IFBLK | 0o660,
          major: 8,
          minor: 0,
          gid: 6,
        })
      ).type,
    ).toBe(P9.Rmknod);
    expect(
      (
        await rpc({
          type: P9.Tmknod,
          dfid: 1,
          name: "initctl",
          mode: S_IFIFO | 0o600,
          major: 0,
          minor: 0,
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rmknod);
    expect(
      (
        await rpc({
          type: P9.Tmknod,
          dfid: 1,
          name: "log",
          mode: S_IFSOCK | 0o777,
          major: 0,
          minor: 0,
          gid: 0,
        })
      ).type,
    ).toBe(P9.Rmknod);

    // Verify rdev + mode via Tgetattr
    await rpc({ type: P9.Twalk, fid: 1, newfid: 3, wnames: ["null"] });
    const nullAttr = (await rpc({
      type: P9.Tgetattr,
      fid: 3,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(nullAttr.mode).toBe(S_IFCHR | 0o666);
    expect(linuxDevMajor(nullAttr.rdev)).toBe(1);
    expect(linuxDevMinor(nullAttr.rdev)).toBe(3);
    await rpc({ type: P9.Tclunk, fid: 3 });

    // Verify Treaddir reports exact POSIX d_type values
    await rpc({ type: P9.Twalk, fid: 0, newfid: 4, wnames: ["dev"] });
    await rpc({ type: P9.Tlopen, fid: 4, flags: P9_DOTL_O.RDONLY | P9_DOTL_O.DIRECTORY });
    const rd = await rpc({ type: P9.Treaddir, fid: 4, offset: 0, count: 8192 });
    expect(rd.type).toBe(P9.Rreaddir);
    if (rd.type === P9.Rreaddir) {
      const dirents = unpackP9Dirents(rd.data);
      const byName = Object.fromEntries(dirents.map((d) => [d.name, d.type]));
      expect(byName).toEqual({
        ".": P9_DT.DIR,
        "..": P9_DT.DIR,
        initctl: P9_DT.FIFO,
        log: P9_DT.SOCK,
        null: P9_DT.CHR,
        sda: P9_DT.BLK,
        sh: P9_DT.LNK,
      });
    }
    await rpc({ type: P9.Tclunk, fid: 4 });
    await rpc({ type: P9.Tclunk, fid: 1 });

    // Verify Filer / YoreFS displays all of these cleanly as ordinary files/aliases
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:filer" });
    const vfs = createVfsInstance({ userFs: createTreeUserFs(storage) });
    await vfs.init();
    const listed = await vfs.list("/Home/Library/linux/dev");
    const filerTypes: Record<string, string | undefined> = Object.fromEntries(
      listed.map((e) => [e.name ?? "", e.type]),
    );
    expect(filerTypes).toEqual({
      initctl: "file",
      log: "file",
      null: "file",
      sda: "file",
      sh: "alias",
    });
    await vfs.dispose();
    await server.dispose();
  });

  test("supports POSIX hard links: shared inode, nlink, bytes, metadata, xattrs, and unlink survival", async () => {
    const { rpc, server, tree, meta } = await setup();

    // Create /original
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 1,
      name: "original",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 1, offset: 0, data: enc.encode("hello") });
    await rpc({ type: P9.Tfsync, fid: 1, datasync: 0 });

    // Hard-link /original → /hardlink
    expect((await rpc({ type: P9.Tlink, dfid: 0, fid: 1, name: "hardlink" })).type).toBe(P9.Rlink);
    // Duplicate hard link fails with EEXIST
    expectErr(await rpc({ type: P9.Tlink, dfid: 0, fid: 1, name: "hardlink" }), P9_ERRNO.EEXIST);
    // Hard-linking a directory fails with EPERM
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "dir", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 9, wnames: ["dir"] });
    expectErr(await rpc({ type: P9.Tlink, dfid: 0, fid: 9, name: "dirlink" }), P9_ERRNO.EPERM);
    await rpc({ type: P9.Tclunk, fid: 9 });

    // Both links report the exact same qid.path (ino) and nlink === 2
    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: ["hardlink"] });
    const a1 = (await rpc({
      type: P9.Tgetattr,
      fid: 1,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    const a2 = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(a1.qid.path).toBe(a2.qid.path);
    expect(a1.nlink).toBe(2);
    expect(a2.nlink).toBe(2);

    // Modifying bytes + mode through fid 1 (/original) is immediately visible through fid 2 (/hardlink)
    await rpc({ type: P9.Twrite, fid: 1, offset: 5, data: enc.encode(" world") });
    await rpc({ type: P9.Tfsync, fid: 1, datasync: 0 });
    await rpc({
      type: P9.Tsetattr,
      fid: 1,
      valid: P9_SETATTR.MODE,
      mode: 0o600,
      uid: 0,
      gid: 0,
      size: 0,
      atime_sec: 0,
      atime_nsec: 0,
      mtime_sec: 0,
      mtime_nsec: 0,
    });

    await rpc({ type: P9.Tlopen, fid: 2, flags: P9_DOTL_O.RDONLY });
    const readViaLink = (await rpc({ type: P9.Tread, fid: 2, offset: 0, count: 64 })) as Rread;
    expect(dec.decode(readViaLink.data)).toBe("hello world");
    const attrViaLink = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(attrViaLink.mode).toBe(S_IFREG | 0o600);

    // Filer sees ordinary files at both names with synchronized bytes
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:hardlink-check" });
    const vfs = createVfsInstance({ userFs: createTreeUserFs(storage) });
    await vfs.init();
    expect(await vfs.readText("/Home/Library/linux/original")).toBe("hello world");
    expect(await vfs.readText("/Home/Library/linux/hardlink")).toBe("hello world");
    await vfs.dispose();

    // Unlink /original → /hardlink survives with nlink === 1 and intact bytes
    await rpc({ type: P9.Tclunk, fid: 1 });
    expect((await rpc({ type: P9.Tunlinkat, dirfid: 0, name: "original", flags: 0 })).type).toBe(
      P9.Runlinkat,
    );
    expectErr(
      await rpc({ type: P9.Twalk, fid: 0, newfid: 3, wnames: ["original"] }),
      P9_ERRNO.ENOENT,
    );

    const afterUnlink = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(afterUnlink.nlink).toBe(1);
    const stillReadable = (await rpc({ type: P9.Tread, fid: 2, offset: 0, count: 64 })) as Rread;
    expect(dec.decode(stillReadable.data)).toBe("hello world");

    await rpc({ type: P9.Tclunk, fid: 2 });
    await server.dispose();
  });

  test("supports extended attributes (list, get, binary set, CREATE/REPLACE, remove)", async () => {
    const { rpc, server } = await setup();

    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 1,
      name: "cap.bin",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o755,
      gid: 0,
    });
    await rpc({ type: P9.Tclunk, fid: 1 });

    // Missing xattr returns ENODATA
    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: ["cap.bin"] });
    expectErr(
      await rpc({ type: P9.Txattrwalk, fid: 2, newfid: 10, name: "user.missing" }),
      P9_ERRNO.ENODATA,
    );

    // XATTR_REPLACE on missing attr fails with ENODATA
    expectErr(
      await rpc({
        type: P9.Txattrcreate,
        fid: 2,
        name: "user.tag",
        attr_size: 4,
        flags: P9_XATTR_REPLACE,
      }),
      P9_ERRNO.ENODATA,
    );

    // Set binary xattr containing NUL and 0xff
    const binVal = new Uint8Array([0x00, 0xff, 0x42, 0x00, 0x7e]);
    expect(
      (
        await rpc({
          type: P9.Txattrcreate,
          fid: 2,
          name: "user.tag",
          attr_size: binVal.byteLength,
          flags: P9_XATTR_CREATE,
        })
      ).type,
    ).toBe(P9.Rxattrcreate);
    expect((await rpc({ type: P9.Twrite, fid: 2, offset: 0, data: binVal })).type).toBe(P9.Rwrite);
    expect((await rpc({ type: P9.Tclunk, fid: 2 })).type).toBe(P9.Rclunk);

    // XATTR_CREATE on existing attr fails with EEXIST
    await rpc({ type: P9.Twalk, fid: 0, newfid: 3, wnames: ["cap.bin"] });
    expectErr(
      await rpc({
        type: P9.Txattrcreate,
        fid: 3,
        name: "user.tag",
        attr_size: 2,
        flags: P9_XATTR_CREATE,
      }),
      P9_ERRNO.EEXIST,
    );

    // Set a second xattr (empty value with XATTR_CREATE)
    expect(
      (
        await rpc({
          type: P9.Txattrcreate,
          fid: 3,
          name: "security.flag",
          attr_size: 0,
          flags: P9_XATTR_CREATE,
        })
      ).type,
    ).toBe(P9.Rxattrcreate);

    // Get xattr via Txattrwalk + Tread
    const walkGet = await rpc({ type: P9.Txattrwalk, fid: 3, newfid: 11, name: "user.tag" });
    expect(walkGet.type).toBe(P9.Rxattrwalk);
    if (walkGet.type === P9.Rxattrwalk) expect(walkGet.size).toBe(binVal.byteLength);
    const readGet = (await rpc({ type: P9.Tread, fid: 11, offset: 0, count: 64 })) as Rread;
    expect(readGet.data).toEqual(binVal);
    await rpc({ type: P9.Tclunk, fid: 11 });

    // List all xattrs via Txattrwalk with name=""
    const walkList = await rpc({ type: P9.Txattrwalk, fid: 3, newfid: 12, name: "" });
    expect(walkList.type).toBe(P9.Rxattrwalk);
    const readList = (await rpc({ type: P9.Tread, fid: 12, offset: 0, count: 256 })) as Rread;
    expect(dec.decode(readList.data)).toBe("security.flag\0user.tag\0");
    await rpc({ type: P9.Tclunk, fid: 12 });

    // Remove xattr (attr_size=0, flags=0)
    expect(
      (await rpc({ type: P9.Txattrcreate, fid: 3, name: "user.tag", attr_size: 0, flags: 0 })).type,
    ).toBe(P9.Rxattrcreate);
    expectErr(
      await rpc({ type: P9.Txattrwalk, fid: 3, newfid: 13, name: "user.tag" }),
      P9_ERRNO.ENODATA,
    );

    await rpc({ type: P9.Tclunk, fid: 3 });
    await server.dispose();
  });

  test("supports advisory flock/fcntl byte-range locks across hard links", async () => {
    const { rpc, server } = await setup();

    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 1,
      name: "db.sqlite",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Tlink, dfid: 0, fid: 1, name: "db.link" });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: ["db.link"] });

    // Process 10 acquires WRLCK on [0, 100) via fid 1
    const lock1 = await rpc({
      type: P9.Tlock,
      fid: 1,
      locktype: P9_LOCK_TYPE.WRLCK,
      flags: 0,
      start: 0,
      length: 100,
      proc_id: 10,
      client_id: "guest",
    });
    expect(lock1).toEqual({ type: P9.Rlock, tag: lock1.tag, status: P9_LOCK_STATUS.SUCCESS });

    // Process 20 tries RDLCK on [50, 20) via hard link fid 2 → BLOCKED
    const lock2 = await rpc({
      type: P9.Tlock,
      fid: 2,
      locktype: P9_LOCK_TYPE.RDLCK,
      flags: 0,
      start: 50,
      length: 20,
      proc_id: 20,
      client_id: "guest",
    });
    expect(lock2).toEqual({ type: P9.Rlock, tag: lock2.tag, status: P9_LOCK_STATUS.BLOCKED });

    // Tgetlock reports proc 10's conflicting write lock
    const probe = await rpc({
      type: P9.Tgetlock,
      fid: 2,
      locktype: P9_LOCK_TYPE.RDLCK,
      start: 50,
      length: 20,
      proc_id: 20,
      client_id: "guest",
    });
    expect(probe.type).toBe(P9.Rgetlock);
    if (probe.type === P9.Rgetlock) {
      expect(probe.locktype).toBe(P9_LOCK_TYPE.WRLCK);
      expect(probe.proc_id).toBe(10);
      expect(probe.start).toBe(0);
      expect(probe.length).toBe(100);
    }

    // Unlock proc 10 → proc 20 succeeds
    await rpc({
      type: P9.Tlock,
      fid: 1,
      locktype: P9_LOCK_TYPE.UNLCK,
      flags: 0,
      start: 0,
      length: 0,
      proc_id: 10,
      client_id: "guest",
    });
    const lock3 = await rpc({
      type: P9.Tlock,
      fid: 2,
      locktype: P9_LOCK_TYPE.RDLCK,
      flags: 0,
      start: 50,
      length: 20,
      proc_id: 20,
      client_id: "guest",
    });
    expect(lock3).toEqual({ type: P9.Rlock, tag: lock3.tag, status: P9_LOCK_STATUS.SUCCESS });

    await rpc({ type: P9.Tclunk, fid: 1 });
    await rpc({ type: P9.Tclunk, fid: 2 });
    await server.dispose();
  });

  test("supports O_TMPFILE creation, materialization via Tlink, and unlinked-open-inode lifetime", async () => {
    const { rpc, server, tree } = await setup();

    // 1. O_TMPFILE created via Tlopen on directory fid, written, then linked into place
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [] });
    const tmp = await rpc({
      type: P9.Tlopen,
      fid: 1,
      flags: P9_DOTL_O.TMPFILE | P9_DOTL_O.RDWR,
    });
    expect(tmp.type).toBe(P9.Rlopen);
    const attr0 = (await rpc({
      type: P9.Tgetattr,
      fid: 1,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(attr0.nlink).toBe(0);
    await rpc({ type: P9.Twrite, fid: 1, offset: 0, data: enc.encode("atomic payload") });
    await rpc({ type: P9.Tfsync, fid: 1, datasync: 0 });
    // Materialize into /published.txt via Tlink
    expect((await rpc({ type: P9.Tlink, dfid: 0, fid: 1, name: "published.txt" })).type).toBe(
      P9.Rlink,
    );
    const attr1 = (await rpc({
      type: P9.Tgetattr,
      fid: 1,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(attr1.nlink).toBe(1);
    await rpc({ type: P9.Tclunk, fid: 1 });

    // Verify materialized file is readable by path
    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: ["published.txt"] });
    await rpc({ type: P9.Tlopen, fid: 2, flags: P9_DOTL_O.RDWR });
    expect(
      dec.decode(((await rpc({ type: P9.Tread, fid: 2, offset: 0, count: 64 })) as Rread).data),
    ).toBe("atomic payload");

    // 2. Unlinked-open-inode: unlink /published.txt while fid 2 is STILL open
    expect(
      (await rpc({ type: P9.Tunlinkat, dirfid: 0, name: "published.txt", flags: 0 })).type,
    ).toBe(P9.Runlinkat);
    // Path is immediately gone and reusable!
    expectErr(
      await rpc({ type: P9.Twalk, fid: 0, newfid: 3, wnames: ["published.txt"] }),
      P9_ERRNO.ENOENT,
    );
    // Open fid 2 keeps working (nlink === 0, read & write succeed)
    const unlinkedAttr = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(unlinkedAttr.nlink).toBe(0);
    await rpc({ type: P9.Twrite, fid: 2, offset: 14, data: enc.encode(" + more") });
    expect(
      dec.decode(((await rpc({ type: P9.Tread, fid: 2, offset: 0, count: 64 })) as Rread).data),
    ).toBe("atomic payload + more");
    // Clunking the last open fid deletes the private unlinked backing file cleanly
    await rpc({ type: P9.Tclunk, fid: 2 });
    expect(
      tree
        .paths()
        .filter((p) => p.startsWith("private/linux-unlinked/") && p !== "private/linux-unlinked/"),
    ).toEqual([]);

    // 3. O_TMPFILE never linked is automatically deleted on clunk
    await rpc({ type: P9.Twalk, fid: 0, newfid: 4, wnames: [] });
    await rpc({ type: P9.Tlopen, fid: 4, flags: P9_DOTL_O.TMPFILE | P9_DOTL_O.RDWR });
    await rpc({ type: P9.Twrite, fid: 4, offset: 0, data: enc.encode("ephemeral") });
    await rpc({ type: P9.Tclunk, fid: 4 });
    expect(
      tree
        .paths()
        .filter((p) => p.startsWith("private/linux-unlinked/") && p !== "private/linux-unlinked/"),
    ).toEqual([]);

    await server.dispose();
  });

  test("handles atomic rename, open-file replacement, and POSIX error cases", async () => {
    const { rpc, server } = await setup();

    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 1,
      name: "old.cfg",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 1, offset: 0, data: enc.encode("old-config") });
    await rpc({ type: P9.Tfsync, fid: 1, datasync: 0 });

    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: [] });
    await rpc({
      type: P9.Tlcreate,
      fid: 2,
      name: "new.cfg.tmp",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 2, offset: 0, data: enc.encode("new-config") });
    await rpc({ type: P9.Tclunk, fid: 2 });

    // Atomically rename new.cfg.tmp over old.cfg while fid 1 STILL holds old.cfg open
    expect(
      (
        await rpc({
          type: P9.Trenameat,
          olddirfid: 0,
          oldname: "new.cfg.tmp",
          newdirfid: 0,
          newname: "old.cfg",
        })
      ).type,
    ).toBe(P9.Rrenameat);

    // Open fid 1 still reads the replaced old-config
    expect(
      dec.decode(((await rpc({ type: P9.Tread, fid: 1, offset: 0, count: 64 })) as Rread).data),
    ).toBe("old-config");
    await rpc({ type: P9.Tclunk, fid: 1 });

    // Walking /old.cfg now sees new-config
    await rpc({ type: P9.Twalk, fid: 0, newfid: 3, wnames: ["old.cfg"] });
    await rpc({ type: P9.Tlopen, fid: 3, flags: P9_DOTL_O.RDONLY });
    expect(
      dec.decode(((await rpc({ type: P9.Tread, fid: 3, offset: 0, count: 64 })) as Rread).data),
    ).toBe("new-config");
    await rpc({ type: P9.Tclunk, fid: 3 });

    // Directory rename & error cases: EISDIR, ENOTDIR, ENOTEMPTY, cycle EINVAL
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "a", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "b", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 4, wnames: ["b"] });
    await rpc({ type: P9.Tmkdir, dfid: 4, name: "nested", mode: 0o755, gid: 0 });
    // Non-empty dir replacement fails with ENOTEMPTY
    expectErr(
      await rpc({ type: P9.Trenameat, olddirfid: 0, oldname: "a", newdirfid: 0, newname: "b" }),
      P9_ERRNO.ENOTEMPTY,
    );
    // File over dir fails with EISDIR
    expectErr(
      await rpc({
        type: P9.Trenameat,
        olddirfid: 0,
        oldname: "old.cfg",
        newdirfid: 0,
        newname: "b",
      }),
      P9_ERRNO.EISDIR,
    );
    // Dir over file fails with ENOTDIR
    expectErr(
      await rpc({
        type: P9.Trenameat,
        olddirfid: 0,
        oldname: "a",
        newdirfid: 0,
        newname: "old.cfg",
      }),
      P9_ERRNO.ENOTDIR,
    );
    // Moving dir into its own descendant fails with EINVAL
    expectErr(
      await rpc({ type: P9.Trenameat, olddirfid: 0, oldname: "b", newdirfid: 4, newname: "sub" }),
      P9_ERRNO.EINVAL,
    );
    // Unlink non-empty dir fails with ENOTEMPTY; unlink dir without AT_REMOVEDIR fails with EISDIR
    expectErr(
      await rpc({ type: P9.Tunlinkat, dirfid: 0, name: "b", flags: P9_AT_REMOVEDIR }),
      P9_ERRNO.ENOTEMPTY,
    );
    expectErr(await rpc({ type: P9.Tunlinkat, dirfid: 0, name: "a", flags: 0 }), P9_ERRNO.EISDIR);
    // Removing empty dir with AT_REMOVEDIR succeeds
    expect(
      (await rpc({ type: P9.Tunlinkat, dirfid: 0, name: "a", flags: P9_AT_REMOVEDIR })).type,
    ).toBe(P9.Runlinkat);

    await rpc({ type: P9.Tclunk, fid: 4 });
    await server.dispose();
  });

  test("cache=loose avoids OPFS stat revalidation while cache=none sees live YoreFS edits immediately", async () => {
    const policy = defaultLinuxRootCachePolicy();
    expect(resolveCacheMode("/nix/store/abc-pkg/bin/sh", policy)).toBe("loose");
    expect(resolveCacheMode("/home/user/notes.txt", policy)).toBe("none");
    expect(resolveCacheMode("/etc/hosts", policy)).toBe("none");
    expect(mountOptionsForCacheMode("loose")).toContain("cache=loose");
    expect(mountOptionsForCacheMode("none")).toContain("cache=none");

    const { rpc, fs, server, tree, meta, clock } = await setup(policy);

    // Populate /nix/store/pkg and /home/user/notes.txt
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "nix", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: ["nix"] });
    await rpc({ type: P9.Tmkdir, dfid: 1, name: "store", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 1, newfid: 2, wnames: ["store"] });
    await rpc({
      type: P9.Tlcreate,
      fid: 2,
      name: "pkg",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o755,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 2, offset: 0, data: enc.encode("immutable-nix") });
    await rpc({ type: P9.Tclunk, fid: 2 });
    await rpc({ type: P9.Tclunk, fid: 1 });

    // Hold a dir fid at /nix/store (as a cache=loose mount does): repeated
    // Twalk + Tgetattr inside /nix/store cause ZERO extra OPFS stats!
    await rpc({ type: P9.Twalk, fid: 0, newfid: 9, wnames: ["nix", "store"] });
    const beforeLoose = fs.metrics();
    for (let i = 0; i < 20; i++) {
      expect((await rpc({ type: P9.Twalk, fid: 9, newfid: 10, wnames: ["pkg"] })).type).toBe(
        P9.Rwalk,
      );
      expect((await rpc({ type: P9.Tgetattr, fid: 10, request_mask: P9_GETATTR.BASIC })).type).toBe(
        P9.Rgetattr,
      );
      await rpc({ type: P9.Tclunk, fid: 10 });
    }
    await rpc({ type: P9.Tclunk, fid: 9 });
    const afterLoose = fs.metrics();
    expect(afterLoose.opfsStats).toBe(beforeLoose.opfsStats);
    expect(afterLoose.cacheHits).toBeGreaterThan(beforeLoose.cacheHits);

    // Create /home/user/notes.txt, then edit it from Yore's VFS (simulating Text app)
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "home", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 5, wnames: ["home"] });
    await rpc({
      type: P9.Tlcreate,
      fid: 5,
      name: "notes.txt",
      flags: P9_DOTL_O.RDWR | P9_DOTL_O.CREAT,
      mode: 0o644,
      gid: 0,
    });
    await rpc({ type: P9.Twrite, fid: 5, offset: 0, data: enc.encode("guest v1") });
    await rpc({ type: P9.Tclunk, fid: 5 });

    // Edit via YoreFS (as Text app does)
    clock.now += 2000;
    const storage = createTreeUserFsStorage({
      tree,
      meta,
      name: "tree:text",
      now: () => clock.now,
    });
    const vfs = createVfsInstance({ userFs: createTreeUserFs(storage, { now: () => clock.now }) });
    await vfs.init();
    expect(await vfs.readText("/Home/Library/linux/home/notes.txt")).toBe("guest v1");
    await vfs.writeText("/Home/Library/linux/home/notes.txt", "edited from Yore Text!");
    await vfs.dispose();

    // Under cache=none, the guest immediately sees the updated size and bytes!
    await rpc({ type: P9.Twalk, fid: 0, newfid: 6, wnames: ["home", "notes.txt"] });
    const ga = (await rpc({
      type: P9.Tgetattr,
      fid: 6,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(ga.size).toBe(enc.encode("edited from Yore Text!").byteLength);
    await rpc({ type: P9.Tlopen, fid: 6, flags: P9_DOTL_O.RDONLY });
    const rd = (await rpc({ type: P9.Tread, fid: 6, offset: 0, count: 128 })) as Rread;
    expect(dec.decode(rd.data)).toBe("edited from Yore Text!");
    await rpc({ type: P9.Tclunk, fid: 6 });

    await server.dispose();
  });

  test("supports multi-mount aname subpaths and case-sensitive names", async () => {
    const { rpc, server } = await setup();

    // Case-sensitive siblings coexist
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "CaseDir", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "casedir", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: ["CaseDir"] });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 2, wnames: ["casedir"] });
    const upper = (await rpc({
      type: P9.Tgetattr,
      fid: 1,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    const lower = (await rpc({
      type: P9.Tgetattr,
      fid: 2,
      request_mask: P9_GETATTR.BASIC,
    })) as Rgetattr;
    expect(upper.mode & S_IFDIR).toBe(S_IFDIR);
    expect(lower.mode & S_IFDIR).toBe(S_IFDIR);
    expect(upper.qid.path).not.toBe(lower.qid.path);

    // Attach a second connection (cid=1) directly to aname="/CaseDir"
    await rpc({ type: P9.Tversion, msize: 65536, version: P9_DOTL_VERSION }, 1);
    const subAttach = await rpc(
      { type: P9.Tattach, fid: 0, afid: P9_NOFID, uname: "root", aname: "/CaseDir", n_uname: 0 },
      1,
    );
    expect(subAttach.type).toBe(P9.Rattach);
    if (subAttach.type === P9.Rattach) {
      expect(subAttach.qid.path).toBe(upper.qid.path);
    }

    await rpc({ type: P9.Tclunk, fid: 1 });
    await rpc({ type: P9.Tclunk, fid: 2 });
    await rpc({ type: P9.Tclunk, fid: 0 }, 1);
    await server.dispose();
  });

  test("seeds Debian non-ASCII /etc symlink and /usr regular file over Linux C-locale OPFS without TypeMismatchError", async () => {
    // Emulate Chromium's Linux C/POSIX locale OPFS behavior where raw non-ASCII
    // segments resolve to "" (TypeMismatchError on getFileHandle, parent self on
    // getDirectoryHandle) and backslashes throw TypeError.
    interface DirNode {
      kind: "directory";
      children: Map<string, DirNode | FileNode>;
    }
    interface FileNode {
      kind: "file";
      bytes: Uint8Array;
      modifiedAt: number;
    }
    const rootNode: DirNode = { kind: "directory", children: new Map() };
    const handleToDir = new WeakMap<FileSystemDirectoryHandle, DirNode>();
    const domErr = (name: string, msg: string) => new DOMException(msg, name);
    const hasNonAscii = (name: string) => {
      for (let i = 0; i < name.length; i++) {
        if (name.charCodeAt(i) > 0x7f) return true;
      }
      return false;
    };
    const guardSegment = (name: string, op: "file" | "dir" | "remove") => {
      if (name.includes("\\")) throw new TypeError(`Name is not allowed: ${name}`);
      if (hasNonAscii(name)) {
        if (op === "file") throw domErr("TypeMismatchError", "not a file");
        if (op === "remove") throw domErr("InvalidModificationError", "cannot remove self");
        return "self" as const;
      }
      return null;
    };
    const makeFile = (name: string, node: FileNode): FileSystemFileHandle =>
      ({
        kind: "file",
        name,
        getFile: () =>
          Promise.resolve(
            new File([new Uint8Array(node.bytes)], name, { lastModified: node.modifiedAt }),
          ),
      }) as unknown as FileSystemFileHandle;
    const makeDir = (node: DirNode, dirName: string): FileSystemDirectoryHandle => {
      const h = {
        kind: "directory",
        name: dirName,
        isSameEntry: (other: FileSystemHandle) =>
          Promise.resolve(handleToDir.get(other as FileSystemDirectoryHandle) === node),
        getDirectoryHandle(name: string, opts?: FileSystemGetDirectoryOptions) {
          try {
            if (guardSegment(name, "dir") === "self") {
              return Promise.resolve(h as unknown as FileSystemDirectoryHandle);
            }
          } catch (e) {
            return Promise.reject(e instanceof Error ? e : new Error(String(e)));
          }
          let child = node.children.get(name);
          if (!child) {
            if (!opts?.create) return Promise.reject(domErr("NotFoundError", name));
            child = { kind: "directory", children: new Map() };
            node.children.set(name, child);
          }
          if (child.kind !== "directory") return Promise.reject(domErr("TypeMismatchError", name));
          return Promise.resolve(makeDir(child, name));
        },
        getFileHandle(name: string, opts?: FileSystemGetFileOptions) {
          try {
            guardSegment(name, "file");
          } catch (e) {
            return Promise.reject(e instanceof Error ? e : new Error(String(e)));
          }
          let child = node.children.get(name);
          if (!child) {
            if (!opts?.create) return Promise.reject(domErr("NotFoundError", name));
            child = { kind: "file", bytes: new Uint8Array(0), modifiedAt: Date.now() };
            node.children.set(name, child);
          }
          if (child.kind !== "file") return Promise.reject(domErr("TypeMismatchError", name));
          return Promise.resolve(makeFile(name, child));
        },
        removeEntry(name: string) {
          try {
            guardSegment(name, "remove");
          } catch (e) {
            return Promise.reject(e instanceof Error ? e : new Error(String(e)));
          }
          if (!node.children.delete(name)) return Promise.reject(domErr("NotFoundError", name));
          return Promise.resolve();
        },
        async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
          await Promise.resolve();
          for (const [k, v] of node.children) {
            yield [k, v.kind === "directory" ? makeDir(v, k) : makeFile(k, v)];
          }
        },
      } as unknown as FileSystemDirectoryHandle;
      handleToDir.set(h, node);
      return h;
    };
    const writer: OpfsWriter = {
      kind: "sync-handle",
      async write(path, data) {
        const rel = path[0] === "yorefs" ? path.slice(1) : path;
        let cur = rootNode;
        for (const seg of rel.slice(0, -1)) {
          guardSegment(seg, "dir");
          const next = cur.children.get(seg);
          if (!next || next.kind !== "directory") throw domErr("NotFoundError", seg);
          cur = next;
        }
        const leaf = rel.at(-1) as string;
        guardSegment(leaf, "file");
        cur.children.set(leaf, {
          kind: "file",
          bytes: new Uint8Array(await data.arrayBuffer()),
          modifiedAt: Date.now(),
        });
      },
      truncate: () => Promise.resolve(),
      dispose: () => Promise.resolve(),
    };

    const tree = createOpfsTree(makeDir(rootNode, "yorefs"), ["yorefs"], writer, {
      supportsCreateWritable: false,
    });
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();
    const server = createNinePRootServer({ fs });

    let nextTag = 1;
    const rpc = async (msg: P9Request): Promise<P9Reply> =>
      decodeP9(await server.handle(encodeP9({ ...msg, tag: nextTag++ }), 0)) as P9Reply;

    await rpc({ type: P9.Tversion, msize: 65536, version: P9_DOTL_VERSION });
    await rpc({ type: P9.Tattach, fid: 0, afid: P9_NOFID, uname: "root", aname: "/", n_uname: 0 });

    const pemName = "NetLock_Arany_=Class_Gold=_Főtanúsítvány.pem";
    const crtName = "NetLock_Arany_=Class_Gold=_Főtanúsítvány.crt";
    const crtTarget = `/usr/share/ca-certificates/mozilla/${crtName}`;

    // Create /etc/ssl/certs and symlink NetLock_...pem -> /usr/share/ca-certificates/mozilla/NetLock_...crt
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "etc", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 1, wnames: ["etc"] });
    await rpc({ type: P9.Tmkdir, dfid: 1, name: "ssl", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 1, newfid: 2, wnames: ["ssl"] });
    await rpc({ type: P9.Tmkdir, dfid: 2, name: "certs", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 2, newfid: 3, wnames: ["certs"] });

    const sym = await rpc({
      type: P9.Tsymlink,
      fid: 3,
      name: pemName,
      symtgt: crtTarget,
      gid: 0,
    });
    expect(sym.type).toBe(P9.Rsymlink);

    // Create /usr/<crtName> regular file
    await rpc({ type: P9.Tmkdir, dfid: 0, name: "usr", mode: 0o755, gid: 0 });
    await rpc({ type: P9.Twalk, fid: 0, newfid: 4, wnames: ["usr"] });
    await rpc({
      type: P9.Tlcreate,
      fid: 4,
      name: crtName,
      flags: P9_DOTL_O.WRONLY | P9_DOTL_O.CREAT | P9_DOTL_O.EXCL,
      mode: 0o644,
      gid: 0,
    });
    const wr = await rpc({ type: P9.Twrite, fid: 4, offset: 0, data: enc.encode("BEGIN CERT") });
    expect(wr.type).toBe(P9.Rwrite);
    await rpc({ type: P9.Tclunk, fid: 4 });

    // Verify Twalk + Treadlink + Tread succeed and preserve exact UTF-8 names
    expect((await rpc({ type: P9.Twalk, fid: 3, newfid: 5, wnames: [pemName] })).type).toBe(
      P9.Rwalk,
    );
    const rl = (await rpc({ type: P9.Treadlink, fid: 5 })) as Rreadlink;
    expect(rl.target).toBe(crtTarget);
    await rpc({ type: P9.Tclunk, fid: 5 });

    expect((await rpc({ type: P9.Twalk, fid: 0, newfid: 6, wnames: ["usr", crtName] })).type).toBe(
      P9.Rwalk,
    );
    await rpc({ type: P9.Tlopen, fid: 6, flags: P9_DOTL_O.RDONLY });
    const rd = (await rpc({ type: P9.Tread, fid: 6, offset: 0, count: 64 })) as Rread;
    expect(dec.decode(rd.data)).toBe("BEGIN CERT");
    await rpc({ type: P9.Tclunk, fid: 6 });

    await server.dispose();

    // Reload LinuxRootFs from scratch over the same C-locale OPFS tree & MetaStore
    const reloaded = createLinuxRootFs({ tree, meta });
    await reloaded.init();
    const etcDir = await reloaded.lookup(reloaded.rootInodeId, "etc");
    expect(etcDir).not.toBeNull();
    if (!etcDir) throw new Error("expected etc dir");
    const sslDir = await reloaded.lookup(etcDir.inodeId, "ssl");
    expect(sslDir).not.toBeNull();
    if (!sslDir) throw new Error("expected ssl dir");
    const certsDir = await reloaded.lookup(sslDir.inodeId, "certs");
    expect(certsDir).not.toBeNull();
    if (!certsDir) throw new Error("expected certs dir");
    const entries = await reloaded.readdir(certsDir.inodeId);
    expect(entries.map((e) => e.name)).toContain(pemName);
    const pemStat = await reloaded.lookup(certsDir.inodeId, pemName);
    expect(pemStat?.kind).toBe("symlink");
    if (!pemStat) throw new Error("expected pem symlink");
    expect(await reloaded.readlink(pemStat.inodeId)).toBe(crtTarget);
    await reloaded.dispose();
  });
});
