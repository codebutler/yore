// @ts-nocheck
// Runs the REAL vendored uutils coreutils.wasm over a MemVfs — proving the
// "real coreutils over our live SyncVfs" stack end-to-end, headless.
import { test, expect, describe, beforeAll } from "bun:test";
import { runWasi } from "./host.ts";
import { loadCoreutils, makeCoreutilsRunner } from "./coreutils.ts";
import { MemVfs } from "./sync-vfs.ts";
import { createKernel } from "../../../kernel.ts";
import { Stream } from "../stream.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

let MOD;
let APPLETS;
beforeAll(async () => {
  ({ module: MOD, applets: APPLETS } = await loadCoreutils());
});

/** Run one applet via runWasi over `mem`; return { out, err, code }. */
function run(mem, argv, { stdin = new Uint8Array(0), cwd = "/" } = {}) {
  let out = "";
  let err = "";
  const code = runWasi({
    module: MOD,
    argv: ["coreutils", ...argv],
    env: { COLUMNS: "80", LINES: "24" },
    cwd,
    syncVfs: mem,
    stdin,
    onStdout: (b) => (out += dec(b)),
    onStderr: (b) => (err += dec(b)),
  });
  return { out, err, code };
}

describe("coreutils.wasm loads", () => {
  test("compiles + lists the expected applets", () => {
    expect(APPLETS).toContain("ls");
    expect(APPLETS).toContain("cat");
    expect(APPLETS.length).toBeGreaterThan(60);
  });
});

describe("real uutils over a MemVfs (runWasi)", () => {
  test("echo + seq (no FS)", () => {
    expect(run(new MemVfs(), ["echo", "hello", "world"]).out).toBe("hello world\n");
    expect(run(new MemVfs(), ["seq", "1", "3"]).out).toBe("1\n2\n3\n");
  });

  test("ls lists real VFS directory entries", () => {
    const mem = MemVfs.from({ Home: { "a.txt": "x", "b.txt": "y", sub: {} } });
    const { out, code } = run(mem, ["ls", "/Home"]);
    expect(code).toBe(0);
    expect(out.split(/\s+/).filter(Boolean).sort()).toEqual(["a.txt", "b.txt", "sub"]);
  });

  // Relative paths: a WASI host can't set the guest's emulated cwd (wasi-libc
  // defaults it to "/"), so the vendored binaries chdir(getenv("PWD")) at
  // startup (wasi-pwd-chdir.patch) and runWasi defaults PWD to its cwd arg.
  // Regression for "bare ls in /Home listed / and relative operands ENOENT'd".
  test("bare ls lists the cwd, not the root", () => {
    const mem = MemVfs.from({ Home: { "a.txt": "x", Documents: {} }, Apps: {} });
    const { out, code } = run(mem, ["ls"], { cwd: "/Home" });
    expect(code).toBe(0);
    expect(out.split(/\s+/).filter(Boolean).sort()).toEqual(["Documents", "a.txt"]);
  });

  test("relative operands resolve against cwd; absolute still against /", () => {
    const mem = MemVfs.from({ Home: { "a.txt": "x", Documents: {} }, Apps: {} });
    expect(run(mem, ["cat", "a.txt"], { cwd: "/Home" }).out).toBe("x");
    expect(run(mem, ["ls", "Documents"], { cwd: "/Home" }).code).toBe(0);
    expect(run(mem, ["ls", "/Apps"], { cwd: "/Home" }).code).toBe(0);
    expect(run(mem, ["mkdir", "sub"], { cwd: "/Home" }).code).toBe(0);
    expect(mem.stat("/Home/sub")).toEqual({ type: "dir", size: 0 });
  });

  test("cat reads a VFS file", () => {
    const mem = MemVfs.from({ "greeting.txt": "hello\nfrom\nvfs\n" });
    expect(run(mem, ["cat", "/greeting.txt"]).out).toBe("hello\nfrom\nvfs\n");
  });

  test("mkdir creates a real VFS directory", () => {
    const mem = MemVfs.from({ Home: {} });
    expect(run(mem, ["mkdir", "/Home/new"]).code).toBe(0);
    expect(mem.stat("/Home/new")).toEqual({ type: "dir", size: 0 });
  });

  test("cp copies a file within the VFS", () => {
    const mem = MemVfs.from({ Home: { "a.txt": "content" } });
    expect(run(mem, ["cp", "/Home/a.txt", "/Home/b.txt"]).code).toBe(0);
    expect(dec(mem.read("/Home/b.txt", 0))).toBe("content");
  });

  test("rm removes a file", () => {
    const mem = MemVfs.from({ Home: { "a.txt": "x" } });
    expect(run(mem, ["rm", "/Home/a.txt"]).code).toBe(0);
    expect(mem.stat("/Home/a.txt")).toBeNull();
  });

  // NB: `mv` is a v1 gap — the @bjorn3 shim doesn't route path_rename to Fds,
  // and uutils mv only falls back to copy on EXDEV (not the ENOTSUP the shim
  // returns). cp + rm cover the need; documented in vendor/coreutils/SOURCE.md.

  test("filters read stdin: wc -l, sort, head", () => {
    const mem = new MemVfs();
    expect(run(mem, ["wc", "-l"], { stdin: enc("a\nb\nc\n") }).out.trim()).toBe("3");
    expect(run(mem, ["sort"], { stdin: enc("c\na\nb\n") }).out).toBe("a\nb\nc\n");
    expect(run(mem, ["head", "-n", "2"], { stdin: enc("1\n2\n3\n4\n") }).out).toBe("1\n2\n");
  });

  test("a missing file is a non-zero exit with a diagnostic", () => {
    const r = run(new MemVfs(), ["cat", "/nope.txt"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/No such file|cannot/i);
  });
});

describe("coreutils as the kernel's wasiRunner", () => {
  test("spawn ls through the kernel → real output over the VFS", async () => {
    const mem = MemVfs.from({ Home: { "x.txt": "1", "y.txt": "2" } });
    const kernel = createKernel({
      wasiRunner: makeCoreutilsRunner({ module: MOD, applets: APPLETS, syncVfs: mem }),
    });
    const stdin = new Stream();
    stdin.end();
    const stdout = new Stream();
    const code = await kernel
      .spawn({ argv: ["ls", "/Home"], env: {}, cwd: "/", stdin, stdout })
      .wait();
    stdout.end();
    expect(code).toBe(0);
    expect(
      dec(await stdout.readAll())
        .split(/\s+/)
        .filter(Boolean)
        .sort(),
    ).toEqual(["x.txt", "y.txt"]);
  });

  test("a pipeline echo | (coreutils) wc -c streams through the kernel", async () => {
    const mem = new MemVfs();
    const kernel = createKernel({
      wasiRunner: makeCoreutilsRunner({ module: MOD, applets: APPLETS, syncVfs: mem }),
    });
    kernel.register("emit", ({ stdout }) => {
      stdout.write(enc("12345"));
      return 0;
    });
    const pipe = kernel.pipe();
    const out = new Stream();
    const a = kernel.spawn({ argv: ["emit"], stdout: pipe });
    const b = kernel.spawn({ argv: ["wc", "-c"], stdin: pipe, stdout: out, cwd: "/" });
    await a.wait();
    pipe.end();
    await b.wait();
    out.end();
    expect(dec(await out.readAll()).trim()).toBe("5");
  });

  test("an unknown command exits 127", async () => {
    const kernel = createKernel({
      wasiRunner: makeCoreutilsRunner({ module: MOD, applets: APPLETS, syncVfs: new MemVfs() }),
    });
    const stdin = new Stream();
    stdin.end();
    const stderr = new Stream();
    const code = await kernel.spawn({ argv: ["definitelynotacommand"], stdin, stderr }).wait();
    stderr.end();
    expect(code).toBe(127);
    expect(dec(await stderr.readAll())).toContain("command not found");
  });
});
