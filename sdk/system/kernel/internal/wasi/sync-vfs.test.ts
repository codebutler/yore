import { test, expect, describe } from "bun:test";
import {
  MemVfs,
  VfsError,
  ERRNO,
  ERRNO_NAME,
  normPath,
  splitPath,
  toAsyncVfs,
} from "./sync-vfs.ts";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const enc = (s: string) => new TextEncoder().encode(s);
function expectCode(fn: () => unknown, code: string): void {
  let error: unknown;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error).toMatchObject({ code });
}

describe("path helpers", () => {
  test("normPath collapses and resolves", () => {
    expect(normPath("/Home/")).toBe("/Home");
    expect(normPath("Home/x")).toBe("/Home/x");
    expect(normPath("/a//b/./c")).toBe("/a/b/c");
    expect(normPath("/a/b/../c")).toBe("/a/c");
    expect(normPath("")).toBe("/");
    expect(normPath("/")).toBe("/");
  });

  test("splitPath returns [parent, base]", () => {
    expect(splitPath("/Home/x")).toEqual(["/Home", "x"]);
    expect(splitPath("/x")).toEqual(["/", "x"]);
    expect(splitPath("/")).toEqual(["/", ""]);
  });
});

describe("MemVfs stat/list", () => {
  test("stat reports type + size; missing is null", () => {
    const fs = MemVfs.from({ Home: { "a.txt": "hello" } });
    expect(fs.stat("/Home")).toEqual({ type: "dir", size: 0 });
    expect(fs.stat("/Home/a.txt")).toEqual({ type: "file", size: 5 });
    expect(fs.stat("/nope")).toBeNull();
  });

  test("list returns sorted immediate children only", () => {
    const fs = MemVfs.from({ Home: { b: "x", a: "y", sub: { deep: "z" } } });
    expect(fs.list("/Home")).toEqual([
      { name: "a", type: "file" },
      { name: "b", type: "file" },
      { name: "sub", type: "dir" },
    ]);
  });

  test("list on a missing dir throws ENOENT; on a file ENOTDIR", () => {
    const fs = MemVfs.from({ Home: { "a.txt": "x" } });
    expectCode(() => fs.list("/nope"), "ENOENT");
    expectCode(() => fs.list("/Home/a.txt"), "ENOTDIR");
  });
});

describe("MemVfs read/write", () => {
  test("read returns a byte range", () => {
    const fs = MemVfs.from({ "f.txt": "abcdefgh" });
    expect(dec(fs.read("/f.txt", 0))).toBe("abcdefgh");
    expect(dec(fs.read("/f.txt", 2, 3))).toBe("cde");
    expect(dec(fs.read("/f.txt", 6, 100))).toBe("gh"); // clamps at EOF
  });

  test("read missing → ENOENT, read dir → EISDIR", () => {
    const fs = MemVfs.from({ Home: {} });
    expectCode(() => fs.read("/x"), "ENOENT");
    expectCode(() => fs.read("/Home"), "EISDIR");
  });

  test("write creates a file and grows it", () => {
    const fs = MemVfs.from({ Home: {} });
    expect(fs.write("/Home/f", 0, enc("abc"))).toBe(3);
    expect(dec(fs.read("/Home/f", 0))).toBe("abc");
    fs.write("/Home/f", 3, enc("def"));
    expect(dec(fs.read("/Home/f", 0))).toBe("abcdef");
  });

  test("write at an offset past EOF zero-fills the gap", () => {
    const fs = MemVfs.from({ Home: {} });
    fs.write("/Home/f", 2, enc("Z"));
    const b = fs.read("/Home/f", 0);
    expect(b.length).toBe(3);
    expect(b[0]).toBe(0);
    expect(b[2]).toBe("Z".charCodeAt(0));
  });

  test("write into a missing dir → ENOENT; over a dir → EISDIR", () => {
    const fs = MemVfs.from({ Home: { sub: {} } });
    expectCode(() => fs.write("/nope/f", 0, enc("x")), "ENOENT");
    expectCode(() => fs.write("/Home/sub", 0, enc("x")), "EISDIR");
  });

  test("truncate shrinks and grows", () => {
    const fs = MemVfs.from({ "f.txt": "abcdef" });
    fs.truncate("/f.txt", 3);
    expect(dec(fs.read("/f.txt", 0))).toBe("abc");
    fs.truncate("/f.txt", 5);
    expect(fs.stat("/f.txt").size).toBe(5);
  });
});

describe("MemVfs mkdir/remove", () => {
  test("mkdir creates; existing → EEXIST; missing parent → ENOENT", () => {
    const fs = MemVfs.from({ Home: {} });
    fs.mkdir("/Home/sub");
    expect(fs.stat("/Home/sub")).toEqual({ type: "dir", size: 0 });
    expectCode(() => {
      fs.mkdir("/Home/sub");
    }, "EEXIST");
    expectCode(() => {
      fs.mkdir("/nope/x");
    }, "ENOENT");
  });

  test("remove unlinks a file and an empty dir", () => {
    const fs = MemVfs.from({ Home: { "a.txt": "x", empty: {} } });
    fs.remove("/Home/a.txt");
    expect(fs.stat("/Home/a.txt")).toBeNull();
    fs.remove("/Home/empty");
    expect(fs.stat("/Home/empty")).toBeNull();
  });

  test("remove a non-empty dir → ENOTEMPTY; missing → ENOENT", () => {
    const fs = MemVfs.from({ Home: { sub: { "a.txt": "x" } } });
    expectCode(() => {
      fs.remove("/Home/sub");
    }, "ENOTEMPTY");
    expectCode(() => {
      fs.remove("/nope");
    }, "ENOENT");
  });
});

describe("VfsError + toAsyncVfs", () => {
  test("VfsError carries code + errno number", () => {
    const e = new VfsError("ENOENT", "/x");
    expect(e.code).toBe("ENOENT");
    expect(e.errno).toBe(ERRNO.ENOENT);
    expect(ERRNO_NAME[ERRNO.ENOENT]).toBe("ENOENT");
  });

  test("toAsyncVfs wraps every method to a promise", async () => {
    const fs = MemVfs.from({ Home: { "a.txt": "hi" } });
    const a = toAsyncVfs(fs);
    expect(await a.stat("/Home/a.txt")).toEqual({ type: "file", size: 2 });
    expect(dec(await a.read("/Home/a.txt", 0))).toBe("hi");
    {
      expect(a.read("/missing")).rejects.toMatchObject({ code: "ENOENT" });
      await Promise.resolve();
    }
  });
});
