import { describe, expect, test } from "bun:test";
import {
  POSIX_NAME_MAX,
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
  clonePosixMeta,
  defaultPosixMeta,
  equalPosixMeta,
  kindFromMode,
  linuxDevMajor,
  linuxDevMinor,
  linuxMakeDev,
  modeTypeForKind,
  msFromTimespec,
  posixKindToRecordType,
  posixMetaFromRecord,
  timespecFromMs,
  validatePosixName,
} from "./linux-posix.ts";
import { createMemoryByteTree, createMemoryMetaStore } from "./backends/memory-tree-store.ts";
import { createTreeUserFs, createTreeUserFsStorage } from "./backends/tree-user-fs.ts";
import { createVfsInstance } from "./vfs-instance.ts";

describe("linux-posix metadata helpers", () => {
  test("encodes and decodes Linux device numbers (standard and extended)", () => {
    for (const [major, minor] of [
      [0, 0],
      [1, 3], // /dev/null
      [1, 5], // /dev/zero
      [8, 0], // /dev/sda
      [136, 42], // /dev/pts/42
      [259, 300], // extended minor > 255
      [4096, 1024], // extended major > 4095
    ] as const) {
      const rdev = linuxMakeDev(major, minor);
      expect(linuxDevMajor(rdev)).toBe(major);
      expect(linuxDevMinor(rdev)).toBe(minor);
    }
  });

  test("maps POSIX kinds to modes and Filer-safe YoreFS record types", () => {
    expect(kindFromMode(S_IFREG | 0o644)).toBe("file");
    expect(kindFromMode(S_IFDIR | 0o755)).toBe("directory");
    expect(kindFromMode(S_IFLNK | 0o777)).toBe("symlink");
    expect(kindFromMode(S_IFIFO | 0o600)).toBe("fifo");
    expect(kindFromMode(S_IFSOCK | 0o755)).toBe("socket");
    expect(kindFromMode(S_IFCHR | 0o666)).toBe("char");
    expect(kindFromMode(S_IFBLK | 0o660)).toBe("block");
    expect(kindFromMode(0)).toBeNull();

    expect(modeTypeForKind("fifo")).toBe(S_IFIFO);
    expect(modeTypeForKind("socket")).toBe(S_IFSOCK);
    expect(modeTypeForKind("char")).toBe(S_IFCHR);
    expect(modeTypeForKind("block")).toBe(S_IFBLK);

    // Filer displays directories as folders, symlinks as aliases, and all
    // regular + special POSIX nodes cleanly as ordinary files.
    expect(posixKindToRecordType("directory")).toBe("folder");
    expect(posixKindToRecordType("symlink")).toBe("alias");
    expect(posixKindToRecordType("file")).toBe("file");
    expect(posixKindToRecordType("fifo")).toBe("file");
    expect(posixKindToRecordType("socket")).toBe("file");
    expect(posixKindToRecordType("char")).toBe("file");
    expect(posixKindToRecordType("block")).toBe("file");
  });

  test("preserves nanosecond timestamps and SUID/SGID/sticky mode bits", () => {
    const meta = defaultPosixMeta("file", 1_700_000_000_123, {
      mode: S_ISUID | S_ISGID | S_ISVTX | 0o755,
      uid: 1000,
      gid: 1000,
      atime: { sec: 1_700_000_000, nsec: 123_456_789 },
      mtime: { sec: 1_700_000_001, nsec: 987_654_321 },
      ctime: { sec: 1_700_000_002, nsec: 555_000_111 },
      xattrs: {
        "user.bin": new Uint8Array([0x00, 0x01, 0xff, 0x7f]),
        "security.capability": new Uint8Array([1, 2, 3, 4]),
      },
    });
    expect(meta.mode).toBe(S_IFREG | S_ISUID | S_ISGID | S_ISVTX | 0o755);
    expect(meta.atime).toEqual({ sec: 1_700_000_000, nsec: 123_456_789 });
    expect(msFromTimespec(timespecFromMs(1_700_000_000_456))).toBe(1_700_000_000_456);

    const copy = clonePosixMeta(meta);
    expect(equalPosixMeta(meta, copy)).toBe(true);
    // Mutating original xattr buffer does not affect clone
    if (copy.xattrs?.["user.bin"]) {
      copy.xattrs["user.bin"][0] = 0xaa;
    }
    expect(equalPosixMeta(meta, copy)).toBe(false);
  });

  test("validates POSIX filenames: case-sensitive, allows UTF-8, rejects NUL/slash/>255B", () => {
    expect(() => {
      validatePosixName("Makefile");
    }).not.toThrow();
    expect(() => {
      validatePosixName("makefile");
    }).not.toThrow();
    expect(() => {
      validatePosixName("file with spaces & 'quotes' (1).txt");
    }).not.toThrow();
    expect(() => {
      validatePosixName("日本語-🚀.bin");
    }).not.toThrow();
    expect(() => {
      validatePosixName("a".repeat(POSIX_NAME_MAX));
    }).not.toThrow();

    expect(() => {
      validatePosixName("");
    }).toThrow(/EINVAL/);
    expect(() => {
      validatePosixName(".");
    }).toThrow(/EINVAL/);
    expect(() => {
      validatePosixName("..");
    }).toThrow(/EINVAL/);
    expect(() => {
      validatePosixName("a/b");
    }).toThrow(/EINVAL/);
    expect(() => {
      validatePosixName("bad\0name");
    }).toThrow(/EINVAL/);
    expect(() => {
      validatePosixName("a".repeat(POSIX_NAME_MAX + 1));
    }).toThrow(/ENAMETOOLONG/);
    // Multi-byte UTF-8 exceeding 255 bytes even with < 255 code units
    expect(() => {
      validatePosixName("é".repeat(128));
    }).toThrow(/ENAMETOOLONG/);
  });

  test("round-trips POSIX metadata and binary xattrs through tree-user-fs and VFS cleanly for Filer", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const storage = createTreeUserFsStorage({ tree, meta, name: "tree:test" });
    const userFs = createTreeUserFs(storage);
    const vfs = createVfsInstance({ userFs });
    await vfs.init();

    await vfs.mkdir("/Home/Library/linux/etc");
    const posix = defaultPosixMeta("file", 1_700_000_000_000, {
      mode: 0o600,
      uid: 0,
      gid: 42,
      atime: { sec: 1_700_000_000, nsec: 111 },
      mtime: { sec: 1_700_000_001, nsec: 222 },
      ctime: { sec: 1_700_000_002, nsec: 333 },
      xattrs: { "user.secret": new Uint8Array([0, 255, 10, 20]) },
    });
    await vfs.write("/Home/Library/linux/etc/shadow", {
      type: "file",
      blob: new Blob(["root:*:0:0\n"]),
      mime: "text/plain",
      size: 11,
      posix,
    });

    // Special FIFO node appears as an ordinary file to Filer
    const fifoPosix = defaultPosixMeta("fifo", 1_700_000_000_000, {
      mode: 0o640,
      uid: 1000,
      gid: 1000,
    });
    await vfs.write("/Home/Library/linux/etc/pipe", {
      type: posixKindToRecordType("fifo"),
      posix: fifoPosix,
    });

    const entries = await vfs.list("/Home/Library/linux/etc");
    const shadow = entries.find((e) => e.name === "shadow");
    const pipe = entries.find((e) => e.name === "pipe");
    expect(shadow?.type).toBe("file");
    expect(pipe?.type).toBe("file");
    expect(await vfs.readText("/Home/Library/linux/etc/shadow")).toBe("root:*:0:0\n");

    const parsedShadow = posixMetaFromRecord(shadow ?? {});
    expect(parsedShadow.uid).toBe(0);
    expect(parsedShadow.gid).toBe(42);
    expect(parsedShadow.mode).toBe(S_IFREG | 0o600);
    expect(parsedShadow.mtime).toEqual({ sec: 1_700_000_001, nsec: 222 });
    expect(parsedShadow.xattrs?.["user.secret"]).toEqual(new Uint8Array([0, 255, 10, 20]));

    const parsedPipe = posixMetaFromRecord(pipe ?? {});
    expect(parsedPipe.kind).toBe("fifo");
    expect(parsedPipe.mode).toBe(S_IFIFO | 0o640);

    // Patching binary xattr value is NOT treated as a no-op patch
    await vfs.patch("/Home/Library/linux/etc/shadow", {
      posix: {
        ...parsedShadow,
        xattrs: { "user.secret": new Uint8Array([9, 8, 7, 6]) },
      },
    } as Record<string, unknown>);
    const afterPatch = posixMetaFromRecord(
      (await vfs.stat("/Home/Library/linux/etc/shadow")) ?? {},
    );
    expect(afterPatch.xattrs?.["user.secret"]).toEqual(new Uint8Array([9, 8, 7, 6]));

    await vfs.dispose();
  });
});
