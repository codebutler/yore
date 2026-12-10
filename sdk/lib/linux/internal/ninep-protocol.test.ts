import { describe, expect, test } from "bun:test";
import {
  P9,
  P9_DOTL_VERSION,
  P9_DT,
  P9_ERRNO,
  P9_GETATTR,
  P9_LOCK_STATUS,
  P9_LOCK_TYPE,
  P9_QT,
  P9_SETATTR,
  P9_V9FS_MAGIC,
  decodeP9,
  encodeP9,
  makeP9Qid,
  packP9Dirent,
  peekP9Tag,
  unpackP9Dirents,
  type P9Message,
} from "./ninep-protocol.ts";

describe("9P2000.L complete wire codec", () => {
  const qid = makeP9Qid(P9_QT.FILE, 7, 123456);

  const cases: P9Message[] = [
    { type: P9.Tversion, tag: 0xffff, msize: 524288, version: P9_DOTL_VERSION },
    { type: P9.Rversion, tag: 0xffff, msize: 524288, version: P9_DOTL_VERSION },
    { type: P9.Tauth, tag: 1, afid: 1, uname: "root", aname: "/", n_uname: 0 },
    { type: P9.Rauth, tag: 1, aqid: qid },
    {
      type: P9.Tattach,
      tag: 2,
      fid: 0,
      afid: 0xffffffff,
      uname: "root",
      aname: "/nix/store",
      n_uname: 0,
    },
    { type: P9.Rattach, tag: 2, qid: makeP9Qid(P9_QT.DIR, 1, 1) },
    { type: P9.Rlerror, tag: 3, ecode: P9_ERRNO.ENODATA },
    { type: P9.Tstatfs, tag: 4, fid: 0 },
    {
      type: P9.Rstatfs,
      tag: 4,
      fstype: P9_V9FS_MAGIC,
      bsize: 4096,
      blocks: 1000,
      bfree: 500,
      bavail: 500,
      files: 200,
      ffree: 100,
      fsid: 42,
      namelen: 255,
    },
    { type: P9.Tlopen, tag: 5, fid: 1, flags: 0o20200002 },
    { type: P9.Rlopen, tag: 5, qid, iounit: 524264 },
    { type: P9.Tlcreate, tag: 6, fid: 1, name: "hello.txt", flags: 2, mode: 0o644, gid: 100 },
    { type: P9.Rlcreate, tag: 6, qid, iounit: 524264 },
    { type: P9.Tsymlink, tag: 7, fid: 1, name: "link", symtgt: "/usr/bin/env", gid: 0 },
    { type: P9.Rsymlink, tag: 7, qid: makeP9Qid(P9_QT.SYMLINK, 0, 99) },
    { type: P9.Tmknod, tag: 8, dfid: 1, name: "null", mode: 0o020666, major: 1, minor: 3, gid: 0 },
    { type: P9.Rmknod, tag: 8, qid },
    { type: P9.Tlink, tag: 9, dfid: 1, fid: 2, name: "hardlink" },
    { type: P9.Rlink, tag: 9 },
    { type: P9.Trename, tag: 10, fid: 2, dfid: 1, name: "renamed" },
    { type: P9.Rrename, tag: 10 },
    { type: P9.Treadlink, tag: 11, fid: 3 },
    { type: P9.Rreadlink, tag: 11, target: "../target" },
    { type: P9.Tgetattr, tag: 12, fid: 2, request_mask: P9_GETATTR.ALL },
    {
      type: P9.Rgetattr,
      tag: 12,
      valid: P9_GETATTR.BASIC,
      qid,
      mode: 0o104755,
      uid: 1000,
      gid: 1000,
      nlink: 3,
      rdev: 259,
      size: 4096,
      blksize: 4096,
      blocks: 8,
      atime_sec: 1700000000,
      atime_nsec: 123,
      mtime_sec: 1700000001,
      mtime_nsec: 456,
      ctime_sec: 1700000002,
      ctime_nsec: 789,
      btime_sec: 0,
      btime_nsec: 0,
      gen: 5,
      data_version: 9,
    },
    {
      type: P9.Tsetattr,
      tag: 13,
      fid: 2,
      valid: P9_SETATTR.MODE | P9_SETATTR.UID | P9_SETATTR.GID | P9_SETATTR.SIZE,
      mode: 0o755,
      uid: 500,
      gid: 500,
      size: 128,
      atime_sec: 1,
      atime_nsec: 2,
      mtime_sec: 3,
      mtime_nsec: 4,
    },
    { type: P9.Rsetattr, tag: 13 },
    { type: P9.Txattrwalk, tag: 14, fid: 2, newfid: 20, name: "user.tag" },
    { type: P9.Rxattrwalk, tag: 14, size: 16 },
    { type: P9.Txattrcreate, tag: 15, fid: 2, name: "user.tag", attr_size: 16, flags: 1 },
    { type: P9.Rxattrcreate, tag: 15 },
    { type: P9.Treaddir, tag: 16, fid: 0, offset: 0, count: 4096 },
    { type: P9.Rreaddir, tag: 16, data: new Uint8Array([1, 2, 3, 4]) },
    { type: P9.Tfsync, tag: 17, fid: 2, datasync: 1 },
    { type: P9.Rfsync, tag: 17 },
    {
      type: P9.Tlock,
      tag: 18,
      fid: 2,
      locktype: P9_LOCK_TYPE.WRLCK,
      flags: 0,
      start: 100,
      length: 50,
      proc_id: 42,
      client_id: "guest-1",
    },
    { type: P9.Rlock, tag: 18, status: P9_LOCK_STATUS.SUCCESS },
    {
      type: P9.Tgetlock,
      tag: 19,
      fid: 2,
      locktype: P9_LOCK_TYPE.WRLCK,
      start: 0,
      length: 0,
      proc_id: 43,
      client_id: "guest-1",
    },
    {
      type: P9.Rgetlock,
      tag: 19,
      locktype: P9_LOCK_TYPE.WRLCK,
      start: 100,
      length: 50,
      proc_id: 42,
      client_id: "guest-1",
    },
    { type: P9.Tmkdir, tag: 20, dfid: 0, name: "sub", mode: 0o755, gid: 0 },
    { type: P9.Rmkdir, tag: 20, qid: makeP9Qid(P9_QT.DIR, 0, 55) },
    { type: P9.Trenameat, tag: 21, olddirfid: 0, oldname: "a", newdirfid: 0, newname: "b" },
    { type: P9.Rrenameat, tag: 21 },
    { type: P9.Tunlinkat, tag: 22, dirfid: 0, name: "b", flags: 0x200 },
    { type: P9.Runlinkat, tag: 22 },
    { type: P9.Tflush, tag: 23, oldtag: 22 },
    { type: P9.Rflush, tag: 23 },
    { type: P9.Twalk, tag: 24, fid: 0, newfid: 5, wnames: ["etc", "hosts"] },
    { type: P9.Rwalk, tag: 24, qids: [makeP9Qid(P9_QT.DIR, 0, 2), qid] },
    { type: P9.Tread, tag: 25, fid: 5, offset: 10, count: 64 },
    { type: P9.Rread, tag: 25, data: new Uint8Array([0xde, 0xad, 0xbe, 0xef]) },
    { type: P9.Twrite, tag: 26, fid: 5, offset: 0, data: new Uint8Array([9, 8, 7]) },
    { type: P9.Rwrite, tag: 26, count: 3 },
    { type: P9.Tclunk, tag: 27, fid: 5 },
    { type: P9.Rclunk, tag: 27 },
    { type: P9.Tremove, tag: 28, fid: 6 },
    { type: P9.Rremove, tag: 28 },
  ];

  test("round-trips every 9P2000.L message type cleanly", () => {
    for (const msg of cases) {
      const wire = encodeP9(msg);
      expect(peekP9Tag(wire)).toBe(msg.tag ?? 0);
      expect(decodeP9(wire)).toEqual(msg);
    }
  });

  test("decodes safely from SharedArrayBuffer-backed views", () => {
    const wire = encodeP9({
      type: P9.Tsymlink,
      tag: 77,
      fid: 1,
      name: "日本語",
      symtgt: "/nix/store/abc-tool/bin/tool",
      gid: 0,
    });
    const sab = new SharedArrayBuffer(wire.byteLength);
    const view = new Uint8Array(sab);
    view.set(wire);
    const decoded = decodeP9(view);
    expect(decoded).toEqual({
      type: P9.Tsymlink,
      tag: 77,
      fid: 1,
      name: "日本語",
      symtgt: "/nix/store/abc-tool/bin/tool",
      gid: 0,
    });
  });

  test("packs and unpacks directory entries with all POSIX d_type kinds", () => {
    const entries = [
      { qid: makeP9Qid(P9_QT.DIR, 1, 1), offset: 1, type: P9_DT.DIR, name: "." },
      { qid: makeP9Qid(P9_QT.FILE, 1, 2), offset: 2, type: P9_DT.FIFO, name: "pipe" },
      { qid: makeP9Qid(P9_QT.FILE, 1, 3), offset: 3, type: P9_DT.CHR, name: "null" },
      { qid: makeP9Qid(P9_QT.FILE, 1, 4), offset: 4, type: P9_DT.BLK, name: "sda" },
      { qid: makeP9Qid(P9_QT.FILE, 1, 5), offset: 5, type: P9_DT.SOCK, name: "bus.sock" },
      { qid: makeP9Qid(P9_QT.SYMLINK, 1, 6), offset: 6, type: P9_DT.LNK, name: "sh" },
    ];
    const packed = entries.map(packP9Dirent);
    const total = packed.reduce((n, b) => n + b.byteLength, 0);
    const joined = new Uint8Array(total);
    let at = 0;
    for (const chunk of packed) {
      joined.set(chunk, at);
      at += chunk.byteLength;
    }
    expect(unpackP9Dirents(joined)).toEqual(entries);
  });

  test("rejects truncated or malformed frames", () => {
    expect(() => decodeP9(new Uint8Array([3, 0, 0, 0]))).toThrow();
    const valid = encodeP9({ type: P9.Twalk, tag: 1, fid: 0, newfid: 1, wnames: ["abc"] });
    expect(() => decodeP9(valid.subarray(0, valid.byteLength - 2))).toThrow();
  });
});
