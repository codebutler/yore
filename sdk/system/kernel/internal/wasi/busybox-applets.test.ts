import { beforeAll, describe, expect, test } from "bun:test";
import { loadBusybox } from "./coreutils.ts";
import { BlockingStdin, BytesStdin, runWasi } from "./host.ts";
import { MemVfs } from "./sync-vfs.ts";

let pkg: Awaited<ReturnType<typeof loadBusybox>>;
beforeAll(async () => {
  pkg = await loadBusybox();
});
const enc = new TextEncoder();
const dec = new TextDecoder();
const imports = {
  poll_stdin: () => 0,
  poll_fd: () => 0,
  get_winsize: () => (80 << 16) | 24,
  sock_connect: () => -5,
  sock_send: () => -5,
  sock_recv: () => -5,
  sock_close: () => 0,
  sock_poll: () => 0,
  sock_resolve: () => -2,
};
function fixture() {
  return MemVfs.from({
    Home: { "a.txt": "hello\nworld\n", "b.txt": "hello\nearth\n", sub: { "c.txt": "nested\n" } },
    tmp: {},
  });
}
function run(args: string[], mem = fixture(), stdin = new Uint8Array(0)) {
  const chunks: Uint8Array[] = [];
  let err = "";
  const code = runWasi({
    module: pkg.module,
    argv: ["busybox", ...args],
    cwd: "/Home",
    env: process.env.DEBUG_COMMANDS ? { YORE_DEBUG_COMMANDS: "1" } : {},
    syncVfs: mem,
    stdin,
    stdoutIsTty: false,
    onStdout: (b) => chunks.push(b.slice()),
    onStderr: (b) => {
      err += dec.decode(b);
    },
    extraImports: { yore: imports },
  });
  const bytes = new Uint8Array(Buffer.concat(chunks));
  return { code, bytes, out: dec.decode(bytes), err };
}

describe("default-enabled BusyBox applets in the real WASI host", () => {
  test("tar reads compressed archives through the shared synchronous decoder", () => {
    const mem = fixture();
    expect(run(["tar", "-cf", "archive.tar", "a.txt"], mem).code).toBe(0);
    const tar = mem.read("/Home/archive.tar");
    for (const [compressor, flag] of [
      ["gzip", "z"],
      ["bzip2", "j"],
    ] as const) {
      const compressed = run([compressor, "-c"], mem, tar);
      expect(compressed.code).toBe(0);
      mem.write("/Home/archive.packed", 0, compressed.bytes);
      const listed = run(["tar", "-t" + flag + "f", "archive.packed"], mem);
      expect(listed.err).toBe("");
      expect(listed.code).toBe(0);
      expect(listed.out).toBe("a.txt\n");
      const piped = run(["tar", "-t" + flag + "f", "-"], mem, compressed.bytes);
      expect(piped.code).toBe(0);
      expect(piped.out).toBe("a.txt\n");
    }
  });
  test("dpkg-deb extracts a gzip-compressed data archive without running scripts", () => {
    const mem = fixture();
    expect(run(["tar", "-cf", "data.tar", "a.txt"], mem).code).toBe(0);
    const compressed = run(["gzip", "-c"], mem, mem.read("/Home/data.tar"));
    const member = (name: string, data: Uint8Array) =>
      Buffer.concat([
        Buffer.from(
          name.padEnd(16) +
            "0".padEnd(12) +
            "0".padEnd(6) +
            "0".padEnd(6) +
            "100644".padEnd(8) +
            String(data.length).padEnd(10) +
            "`\n",
        ),
        data,
        data.length % 2 ? Buffer.from("\n") : Buffer.alloc(0),
      ]);
    mem.write(
      "/Home/package.deb",
      0,
      Buffer.concat([
        Buffer.from("!<arch>\n"),
        member("debian-binary", enc.encode("2.0\n")),
        member("data.tar.gz", compressed.bytes),
      ]),
    );
    const result = run(["dpkg-deb", "-x", "package.deb", "extracted"], mem);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(dec.decode(mem.read("/Home/extracted/a.txt"))).toBe("hello\nworld\n");
  });
  test("tar reads XZ and LZMA archives with the shared decoder", () => {
    const mem = fixture();
    for (const [extension, flag, encoded] of [
      [
        "xz",
        "J",
        "/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj4Cf/AGldADcbyu7jSLGwl3Rxk6H0s6xr9zFffGQbEq1fIZc2ysqNSsJ1e6IGFPUvS3UJr6dBDC9bMJ0/Jmc4RVeDbaiLPHlxSyrgjMzU1Id013oRNmlaelY7LuNKyK/t7+DBkW1YnIZ9UrZIGmO7AAAAAAAfU7d9BngCAgABhQGAUAAAjeCtMbHEZ/sCAAAAAARZWg==",
      ],
      [
        "lzma",
        "a",
        "XQAAgAD//////////wA3G8ru40ixsJd0cZOh9LOsa/cxX3xkGxKtXyGXNsrKjUrCdXuiBhT1L0t1Ca+nQQwvWzCdPyZnOEVXg22oizx5cUsq4IzM1NSHdNd6ETZpWnpWOy7jSsiv7e/gwZFtWJyGfVK2SBunLiv//6+QIAA=",
      ],
    ] as const) {
      mem.write(
        "/Home/archive.tar." + extension,
        0,
        new Uint8Array(Buffer.from(encoded, "base64")),
      );
      const result = run(["tar", "-t" + flag + "f", "archive.tar." + extension], mem);
      expect(result.err).toBe("");
      expect(result.code).toBe(0);
      expect(result.out).toBe("note.txt\n");
    }
  });
  test("compressed archives reject corruption and the bounded output limit", () => {
    const corrupt = new Uint8Array([0x1f, 0x8b, 8, 0, 0]);
    expect(run(["tar", "-tzf", "-"], fixture(), corrupt).code).not.toBe(0);
    const oversized = Bun.gzipSync(new Uint8Array(64 * 1024 * 1024 + 1));
    const result = run(["tar", "-tzf", "-"], fixture(), oversized);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("64 MiB output limit");
  }, 15000);
  test("rpm2cpio decodes a compressed payload from a file", () => {
    const mem = fixture();
    const packed = run(["cpio", "-o", "-H", "newc"], mem, enc.encode("a.txt\n"));
    const compressed = run(["gzip", "-c"], mem, packed.bytes);
    const header = new Uint8Array(128);
    header.set([0xed, 0xab, 0xee, 0xdb], 0);
    header.set([0x8e, 0xad, 0xe8, 1], 96);
    header.set([0x8e, 0xad, 0xe8, 1], 112);
    mem.write("/Home/package.rpm", 0, Buffer.concat([header, compressed.bytes]));
    const result = run(["rpm2cpio", "package.rpm"], mem);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(result.bytes).toEqual(packed.bytes);
  });
  test("volname reads an ISO volume label from an ordinary image file", () => {
    const iso = new Uint8Array(40 * 1024);
    iso.set(enc.encode("YORE_DISC".padEnd(32)), 32808);
    const mem = MemVfs.from({ Home: { "disc.iso": iso } });
    expect(run(["volname", "disc.iso"], mem).out.trim()).toBe("YORE_DISC");
    expect(run(["volname", "missing.iso"], mem).code).not.toBe(0);
  });
  for (const [command, type, options] of [
    ["mkfs.vfat", "vfat", ["-n", "YORE_FAT"]],
    ["mkdosfs", "vfat", ["-n", "YORE_FAT"]],
    ["mkfs.ext2", "ext2", ["-F", "-L", "YORE_EXT"]],
    ["mke2fs", "ext2", ["-F", "-L", "YORE_EXT"]],
    ["mkfs.minix", "minix", []],
  ] as const) {
    test(`${command} creates a recognizable filesystem image`, () => {
      // BusyBox always formats FAT32; use enough clusters for FAT32 probing.
      const size = (type === "vfat" ? 64 : 4) * 1024 * 1024;
      const mem = MemVfs.from({ Home: { "disk.img": new Uint8Array(size) } });
      const formatted = run([command, ...options, "disk.img"], mem);
      expect(formatted.err).toBe("");
      expect(formatted.code).toBe(0);
      const identified = run(["blkid", "disk.img"], mem);
      expect(identified.code).toBe(0);
      expect(identified.out).toContain(`TYPE="${type}"`);
      if (type === "vfat") expect(identified.out).toContain('LABEL="YORE_FAT"');
      if (type === "ext2") expect(identified.out).toContain('LABEL="YORE_EXT"');
      if (command === "mkfs.minix") {
        const checked = run(["fsck.minix", "-f", "disk.img"], mem);
        expect(checked.err).toBe("");
        expect(checked.code).toBe(0);
        expect(checked.out).toContain("Forcing filesystem check");
      }
    });
  }
  test("image utilities reject missing files, bad images and unsupported timer paths", () => {
    const mem = MemVfs.from({ Home: { "disk.img": new Uint8Array(128 * 1024) } });
    expect(run(["fsck.minix", "disk.img"], mem).code).not.toBe(0);
    expect(run(["mkfs.ext2", "disk.img"], mem).code).not.toBe(0); // requires -F for a regular file
    expect(run(["mkfs.vfat", "missing.img"], mem).code).not.toBe(0);
    const timed = run(["mkfs.minix", "-c", "disk.img"], mem);
    expect(timed.code).not.toBe(0);
    expect(timed.err).toContain("alarm");
    expect(mem.read("/Home/disk.img").every((b) => b === 0)).toBe(true);
  });
  test("tune2fs changes an ext2 image label and fdisk inspects an MBR image", () => {
    const mem = MemVfs.from({
      Home: { "disk.img": new Uint8Array(4 * 1024 * 1024) },
      dev: { null: "" },
    });
    expect(run(["mkfs.ext2", "-F", "disk.img"], mem).code).toBe(0);
    expect(run(["tune2fs", "-L", "RENAMED", "disk.img"], mem).code).toBe(0);
    expect(run(["blkid", "disk.img"], mem).out).toContain('LABEL="RENAMED"');
    const mbr = new Uint8Array(512);
    mbr[446 + 4] = 0x0c;
    const view = new DataView(mbr.buffer);
    view.setUint32(446 + 8, 2048, true);
    view.setUint32(446 + 12, 4096, true);
    mbr[510] = 0x55;
    mbr[511] = 0xaa;
    mem.write("/Home/disk.img", 0, mbr);
    const listed = run(["fdisk", "-l", "-u", "disk.img"], mem);
    expect(listed.err).toBe("");
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("FAT32");
    expect(listed.out).toContain("2048");
    expect(mem.read("/Home/disk.img", 0, 512)).toEqual(mbr);
  });
  test("readprofile inspects an explicitly supplied profile file", () => {
    const profile = new Uint8Array(32);
    new DataView(profile.buffer).setUint32(0, 4, true);
    const mem = MemVfs.from({ Home: { profile } });
    const result = run(["readprofile", "-i", "-p", "profile"], mem);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Sampling_step: 4");
  });
  test("fsck.minix repairs an image and commits the repaired bitmap", () => {
    const mem = MemVfs.from({ Home: { "disk.img": new Uint8Array(128 * 1024) } });
    expect(run(["mkfs.minix", "disk.img"], mem).code).toBe(0);
    const bitmap = mem.read("/Home/disk.img", 2048, 1);
    bitmap[0] &= ~2; // root inode marked unused
    mem.write("/Home/disk.img", 2048, bitmap);
    const fixed = run(["fsck.minix", "-f", "-a", "disk.img"], mem);
    expect(fixed.code).toBe(3); // upstream status: filesystem changed, reboot recommended
    expect(fixed.out).toContain("FILE SYSTEM HAS BEEN CHANGED");
    expect(mem.read("/Home/disk.img", 2048, 1)[0] & 2).toBe(2);
    expect(run(["fsck.minix", "-f", "disk.img"], mem).code).toBe(0);
  });
  test("reformime extracts base64 MIME parts and rejects subprocess filtering", () => {
    const mail = enc.encode(
      'Content-Type: application/octet-stream; filename="note.txt"\nContent-Transfer-Encoding: base64\n\naGVsbG8K\n',
    );
    const mem = MemVfs.from({ Home: { extracted: {} } });
    const extracted = run(["reformime", "-x", "extracted/"], mem, mail);
    expect(extracted.code).toBe(0);
    expect(extracted.err).toBe("");
    expect(dec.decode(mem.read("/Home/extracted/note.txt"))).toBe("hello\n");
    const filtered = run(["reformime", "-X", "cat"], mem, mail);
    expect(filtered.code).not.toBe(0);
    expect(filtered.err).toContain("pipe");
  });
  test("cryptpw hashes arguments and stdin with a known MD5 crypt vector", () => {
    const expected = "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n";
    for (const result of [
      run(["cryptpw", "-m", "md5", "-S", "salt", "password"]),
      run(["cryptpw", "-m", "md5", "-S", "salt"], fixture(), enc.encode("password\nignored\n")),
    ] as const) {
      expect(result.code).toBe(0);
      expect(result.err).toBe("");
      expect(result.out).toBe(expected);
    }
  });
  test("cryptpw supports SHA crypt algorithms and generated salts", () => {
    for (const [method, expected] of [
      ["sha256", "$5$salt$Gcm6FsVtF/Qa77ZKD.iwsJlCVPY0XSMgLJL0Hnww/c1"],
      [
        "sha512",
        "$6$salt$IxDD3jeSOb5eB1CX5LBsqZFVkJdido3OUILO5Ifz5iwMuTS4XMS130MTSuDDl3aCI6WouIL9AjRbLCelDCy.g.",
      ],
    ] as const) {
      const result = run(["cryptpw", "-m", method, "-S", "salt", "password"]);
      expect(result.code).toBe(0);
      expect(result.out).toBe(expected + "\n");
    }
    const generated = run(["cryptpw", "-m", "sha512", "password"]);
    expect(generated.code).toBe(0);
    expect(generated.out).toMatch(/^\$6\$[./A-Za-z0-9]{16}\$[./A-Za-z0-9]{86}\n$/);
    expect(
      run(["cryptpw", "-m", "sha512", "-S", generated.out.split("$")[2], "password"]).out,
    ).toBe(generated.out);
  });
  test("manifest matches the compiled applet table, including the multicall entry", () => {
    const listed = run(["--list"]);
    expect(listed.code).toBe(0);
    expect(pkg.applets).toEqual(["busybox", ...listed.out.trim().split("\n")].sort());
    expect(run(["busybox", "--list"]).out).toBe(listed.out);
  });
  test("find traverses relative paths, filters, prunes and prints NUL delimiters", () => {
    expect(run(["find", ".", "-type", "f"]).out.split("\n").filter(Boolean).sort()).toEqual([
      "./a.txt",
      "./b.txt",
      "./sub/c.txt",
    ]);
    expect(run(["find", ".", "-maxdepth", "1", "-name", "*.txt", "-print0"]).out).toBe(
      "./a.txt\0./b.txt\0",
    );
    expect(
      run(["find", ".", "-path", "./sub", "-prune", "-o", "-type", "f", "-print"]).out,
    ).not.toContain("c.txt");
    expect(run(["find", "missing"]).code).not.toBe(0);
  });
  test("find delete changes the actual VFS", () => {
    const mem = fixture();
    expect(run(["find", "sub", "-name", "*.txt", "-delete"], mem).code).toBe(0);
    expect(mem.stat("/Home/sub/c.txt")).toBeNull();
  });
  test("diff and cmp distinguish matching and different files", () => {
    expect(run(["diff", "a.txt", "a.txt"]).code).toBe(0);
    const diff = run(["diff", "-u", "a.txt", "b.txt"]);
    expect(diff.code).toBe(1);
    expect(diff.out).toContain("-world\n+earth");
    expect(run(["cmp", "a.txt", "b.txt"]).code).toBe(1);
    expect(run(["cmp", "a.txt", "a.txt"]).code).toBe(0);
  });
  for (const [compressor, decompressor] of [
    ["gzip", "gunzip"],
    ["bzip2", "bunzip2"],
    ["lzop", "unlzop"],
  ]) {
    test(`${String(compressor)} and ${String(decompressor)} round-trip binary data through stdin`, () => {
      const original = Uint8Array.from({ length: 8192 }, (_, i) => i % 256);
      const packed = run([compressor, "-c"], fixture(), original);
      expect(packed.code).toBe(0);
      const unpacked = run([decompressor, "-c"], fixture(), packed.bytes);
      expect(unpacked.err).toBe("");
      expect(unpacked.code).toBe(0);
      expect(unpacked.bytes).toEqual(original);
    });
  }
  test("tar creates, lists, and extracts nested files", () => {
    const mem = fixture();
    expect(run(["tar", "-cf", "/tmp/files.tar", "a.txt", "sub"], mem).code).toBe(0);
    expect(run(["tar", "-tf", "/tmp/files.tar"], mem).out).toContain("sub/c.txt");
    mem.mkdir("/tmp/extracted");
    const extracted = run(["tar", "-xf", "/tmp/files.tar", "-C", "/tmp/extracted"], mem);
    expect(extracted.err).toBe("");
    expect(extracted.code).toBe(0);
    expect(dec.decode(mem.read("/tmp/extracted/sub/c.txt", 0, 100))).toBe("nested\n");
  });
  test("XZ, LZMA and ZIP decode upstream-compatible archives", () => {
    const mem = fixture();
    for (const [name, command, hex] of [
      [
        "a.xz",
        "unxz",
        "fd377a585a000004e6d6b4460200210116000000742fe5a301000b68656c6c6f0a776f726c640a0087c6ce77ce462bae0001240ca618d8d81fb6f37d010000000004595a",
      ],
      [
        "a.lzma",
        "unlzma",
        "5d00008000ffffffffffffffff00341949ee8ddd16aa6184ab35096169ebfffd35c000",
      ],
      [
        "a.zip",
        "unzip",
        "504b03041400000008000d73455dff5dc5c40e0000000c0000000b0000006d6573736167652e747874cb48cdc9c9e72acf2fca49e10200504b010214031400000008000d73455dff5dc5c40e0000000c0000000b00000000000000000000008001000000006d6573736167652e747874504b0506000000000100010039000000370000000000",
      ],
    ] as const) {
      mem.write("/Home/" + name, 0, new Uint8Array(Buffer.from(hex, "hex")));
      const r = run(command === "unzip" ? [command, "-p", name] : [command, "-c", name], mem);
      expect(r.code).toBe(0);
      expect(r.out).toBe("hello\nworld\n");
    }
  });
  test("cpio archive round-trip and ed file loading", () => {
    const mem = fixture();
    const packed = run(["cpio", "-o", "-H", "newc"], mem, enc.encode("a.txt\nsub/c.txt\n"));
    expect(packed.code).toBe(0);
    expect(run(["cpio", "-t"], mem, packed.bytes).out).toContain("sub/c.txt");
    mem.remove("/Home/a.txt");
    mem.remove("/Home/sub/c.txt");
    expect(run(["cpio", "-i", "-d"], mem, packed.bytes).code).toBe(0);
    expect(dec.decode(mem.read("/Home/sub/c.txt", 0, 100))).toBe("nested\n");
    const ed = run(["ed", "a.txt"], mem, enc.encode("1p\nq\n"));
    expect(ed.err).toBe("");
    expect(ed.out).toContain("hello\n");
  });
  test("buffered HTTP output sends the request before receiving a response", () => {
    let memory: WebAssembly.Memory;
    let sent = "",
      out = "",
      read = false;
    const response = enc.encode("HTTP/1.0 200 OK\r\nContent-Length: 6\r\n\r\nhello\n");
    const code = runWasi({
      module: pkg.module,
      argv: ["busybox", "wget", "-O", "-", "http://127.0.0.1/"],
      syncVfs: fixture(),
      stdoutIsTty: false,
      onInstance: (inst) => {
        memory = inst.exports.memory as WebAssembly.Memory;
      },
      onStdout: (b) => {
        out += dec.decode(b);
      },
      extraImports: {
        yore: {
          ...imports,
          sock_connect: () => 0,
          sock_send: (_fd: number, ptr: number, len: number) => {
            sent += dec.decode(new Uint8Array(memory.buffer, ptr, len));
            return len;
          },
          sock_recv: (_fd: number, ptr: number, len: number) => {
            if (!sent.includes("\r\n\r\n")) return -5;
            if (read) return 0;
            expect(len).toBeGreaterThanOrEqual(response.length);
            read = true;
            new Uint8Array(memory.buffer, ptr, response.length).set(response);
            return response.length;
          },
          sock_poll: () => 1,
        },
      },
    });
    expect(code).toBe(0);
    expect(sent).toStartWith("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n");
    expect(out).toBe("hello\n");
  });
  test("stat sizes, apparent-size du, and tree reflect real files", () => {
    expect(run(["stat", "-c", "%s", "a.txt"]).out).toBe("12\n");
    expect(run(["du", "-b", "."]).out).toContain("31\t.");
    expect(run(["tree", "."]).out).toContain("1 directories, 3 files");
  });
  test("calculators and byte/text filters accept piped input", () => {
    expect(run(["bc"], fixture(), enc.encode("6 * 7\n")).out).toBe("42\n");
    expect(run(["dc"], fixture(), enc.encode("6 7 * p\n")).out).toBe("42\n");
    expect(run(["rev"], fixture(), enc.encode("hello\n")).out).toBe("olleh\n");
    expect(run(["dos2unix"], fixture(), enc.encode("a\r\nb\r\n")).out).toBe("a\nb\n");
  });
  test("mktemp creates distinct files and directories", () => {
    const mem = fixture();
    const first = run(["mktemp", "-d", "/tmp/dirXXXXXX"], mem);
    const second = run(["mktemp", "-d", "/tmp/dirXXXXXX"], mem);
    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(first.out).not.toBe(second.out);
    expect(mem.stat(first.out.trim())?.type).toBe("dir");
  });
  test("unsupported applets and find metadata predicates stay unavailable", () => {
    for (const applet of ["mount", "ps", "chmod"]) {
      expect(pkg.applets).not.toContain(applet);
      expect(run([applet]).code).not.toBe(0);
    }
    expect(run(["find", ".", "-atime", "1"]).code).not.toBe(0);
    expect(run(["date", "-s", "2020-01-01"]).err).toContain("can't set date");
  });
  test("byte buffers and pipes are not terminal input", () => {
    const bytes = new BytesStdin(enc.encode("x"));
    const pipe = new BlockingStdin(() => new Uint8Array(0), false);
    const tty = new BlockingStdin(() => new Uint8Array(0), true);
    expect(bytes.fd_fdstat_get().fdstat.fs_filetype).toBe(pipe.fd_fdstat_get().fdstat.fs_filetype);
    expect(pipe.fd_fdstat_get().fdstat.fs_filetype).not.toBe(
      tty.fd_fdstat_get().fdstat.fs_filetype,
    );
  });
});
