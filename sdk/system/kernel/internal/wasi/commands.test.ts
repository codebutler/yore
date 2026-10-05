import { beforeAll, describe, expect, test } from "bun:test";
import { loadBusybox, loadCoreutils, makeWorkerBinRunner } from "./coreutils.ts";
import { MemVfs, toAsyncVfs } from "./sync-vfs.ts";
import type { TerminalIO } from "../../futex.ts";
import { createKernel } from "../../../kernel.ts";

const enc = new TextEncoder(),
  dec = new TextDecoder();
let packages: Awaited<ReturnType<typeof loadBusybox>>[];
beforeAll(async () => {
  packages = await Promise.all([loadCoreutils(), loadBusybox()]);
});
async function run(
  argv: string[],
  input = "",
  mem = MemVfs.from({ Home: { sub: {} }, tmp: {} }),
  env = {},
  terminal?: TerminalIO,
  cwd = "/Home",
) {
  const kernel = createKernel({
    wasiRunner: makeWorkerBinRunner({ packages, asyncVfs: toAsyncVfs(mem) }),
  });
  const stdin = kernel.pipe(),
    stdout = kernel.pipe(),
    stderr = kernel.pipe();
  stdin.write(enc.encode(input));
  stdin.end();
  const code = await kernel
    .spawn({
      argv,
      cwd,
      env: {
        PATH: "/bin",
        HOME: "/Home",
        ...(process.env.DEBUG_COMMANDS ? { YORE_DEBUG_COMMANDS: "1" } : {}),
        ...env,
      },
      stdin,
      stdout,
      stderr,
      stdinIsTty: false,
      terminal,
    })
    .wait();
  stdout.end();
  stderr.end();
  const result = {
    code,
    out: dec.decode(await stdout.readAll()),
    err: dec.decode(await stderr.readAll()),
    mem,
  };
  if (process.env.DEBUG_COMMANDS)
    console.log(argv, result.code, JSON.stringify(result.out), result.err);
  return result;
}

describe("shared WASI rename and sequential command execution", () => {
  test("stat and find use real modification timestamps through the worker bridge", async () => {
    const mem = MemVfs.from({ Home: { old: "old", recent: "new", reference: "ref" } });
    const stat = mem.stat.bind(mem);
    const now = Date.now();
    const times: Record<string, number> = {
      "/Home/old": now - 3 * 86400_000,
      "/Home/reference": now - 86400_000,
      "/Home/recent": now - 60_000,
    };
    mem.stat = (path) => {
      const entry = stat(path);
      return entry ? { ...entry, modifiedAt: times[path] ?? now } : null;
    };
    const info = await run(["busybox", "stat", "-c", "%s %Y", "old"], "", mem);
    expect(info.code).toBe(0);
    expect(info.out).toBe(`3 ${Math.floor(times["/Home/old"] / 1000)}\n`);
    expect((await run(["find", ".", "-type", "f", "-mtime", "+1"], "", mem)).out).toBe("./old\n");
    expect((await run(["find", ".", "-type", "f", "-mmin", "-5"], "", mem)).out).toBe("./recent\n");
    expect((await run(["find", ".", "-type", "f", "-newer", "reference"], "", mem)).out).toBe(
      "./recent\n",
    );
  });
  test("sync and fsync reach the backing and propagate failures", async () => {
    const mem = MemVfs.from({ Home: { note: "persisted" } });
    let calls = 0;
    mem.sync = () => {
      calls++;
    };
    for (const argv of [
      ["busybox", "sync"],
      ["fsync", "note"],
      ["fsync", "-d", "note"],
    ]) {
      const result = await run(argv, "", mem);
      expect(result.code).toBe(0);
      expect(result.err).toBe("");
    }
    expect(calls).toBe(3);
    mem.sync = () => {
      throw Object.assign(new Error("flush failed"), { code: "EIO" });
    };
    expect((await run(["fsync", "note"], "", mem)).code).not.toBe(0);
    expect((await run(["fsync", "-d", "note"], "", mem)).code).not.toBe(0);
    expect((await run(["busybox", "sync"], "", mem)).code).not.toBe(0);
    expect((await run(["fsync", "missing"], "", mem)).code).not.toBe(0);
  });
  test("envdir reads first lines, trims whitespace, unsets empty files and ignores dotfiles", async () => {
    const mem = MemVfs.from({
      Home: { vars: { MESSAGE: "hello world  \t\nignored\n", REMOVE: "", ".HIDDEN": "secret" } },
    });
    const result = await run(["envdir", "vars", "printenv"], "", mem, {
      REMOVE: "old",
      KEEP: "kept",
    });
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    const lines = result.out.trim().split("\n");
    expect(lines).toContain("MESSAGE=hello world");
    expect(lines).toContain("KEEP=kept");
    expect(lines.some((line) => line.startsWith("REMOVE=") || line.startsWith(".HIDDEN="))).toBe(
      false,
    );
  });
  test("envdir restores cwd before executing, including nested envdir commands", async () => {
    const mem = MemVfs.from({
      Home: { vars: { MESSAGE: "hello" }, more: { MESSAGE: "nested" }, note: "original cwd" },
    });
    const result = await run(["envdir", "vars", "cat", "note"], "", mem);
    expect(result.code).toBe(0);
    expect(result.out).toBe("original cwd");
    expect(
      (await run(["envdir", "vars", "envdir", "more", "printenv", "MESSAGE"], "", mem)).out,
    ).toBe("nested\n");
  });
  test("envdir preserves stdin and child exit status and reports failed launches", async () => {
    const mem = MemVfs.from({ Home: { vars: {}, file: "not a directory" } });
    expect((await run(["envdir", "vars", "cat"], "pipe input", mem)).out).toBe("pipe input");
    expect((await run(["envdir", "vars", "false"], "", mem)).code).toBe(1);
    expect((await run(["envdir", "vars", "missing-command"], "", mem)).code).not.toBe(0);
    for (const path of ["missing", "file"]) {
      const result = await run(["envdir", path, "echo", "should-not-run"], "", mem);
      expect(result.code).not.toBe(0);
      expect(result.out).toBe("");
    }
  });
  test("envdir restores a long Unicode directory path without truncation", async () => {
    const mem = MemVfs.from({ Home: {} });
    let cwd = "/Home";
    for (let i = 0; i < 10; i++) {
      cwd += "/" + "é".repeat(20);
      mem.mkdir(cwd);
    }
    mem.mkdir(cwd + "/vars");
    mem.write(cwd + "/note", 0, enc.encode("long path"));
    const result = await run(["envdir", "vars", "cat", "note"], "", mem, {}, undefined, cwd);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    expect(result.out).toBe("long path");
  });
  for (const command of [["mv"], ["busybox", "mv"]]) {
    test(command.join(" ") + " renames files and replaces an existing file", async () => {
      const mem = MemVfs.from({ Home: { source: "new", destination: "old" } });
      const result = await run([...command, "source", "destination"], "", mem);
      expect(result.code).toBe(0);
      expect(result.err).toBe("");
      expect(mem.stat("/Home/source")).toBeNull();
      expect(dec.decode(mem.read("/Home/destination"))).toBe("new");
    });
    test(command.join(" ") + " moves a directory with its descendants", async () => {
      const mem = MemVfs.from({ Home: { source: { sub: { file: "kept" } }, target: {} } });
      expect((await run([...command, "source", "target"], "", mem)).code).toBe(0);
      expect(mem.stat("/Home/source")).toBeNull();
      expect(dec.decode(mem.read("/Home/target/source/sub/file"))).toBe("kept");
    });
  }
  test("rename failures preserve source and destination", async () => {
    const mem = MemVfs.from({
      Home: { source: { file: "kept" }, target: { source: { other: "also kept" } } },
    });
    expect((await run(["busybox", "mv", "source", "target"], "", mem)).code).not.toBe(0);
    expect(dec.decode(mem.read("/Home/source/file"))).toBe("kept");
    expect(dec.decode(mem.read("/Home/target/source/other"))).toBe("also kept");
    expect((await run(["mv", "source", "source/child"], "", mem)).code).not.toBe(0);
    expect((await run(["mv", "source/file", "missing/file"], "", mem)).code).not.toBe(0);
    expect(dec.decode(mem.read("/Home/source/file"))).toBe("kept");
  });
  test("patch actually replaces the original and can reverse the change", async () => {
    const mem = MemVfs.from({ Home: { "note.txt": "before\n" }, tmp: {} });
    const diff = "--- note.txt\n+++ note.txt\n@@ -1 +1 @@\n-before\n+after\n";
    expect((await run(["patch", "-p0"], diff, mem)).code).toBe(0);
    expect(dec.decode(mem.read("/Home/note.txt"))).toBe("after\n");
    expect((await run(["patch", "-R", "-p0"], diff, mem)).code).toBe(0);
    expect(dec.decode(mem.read("/Home/note.txt"))).toBe("before\n");
  });
  test("xargs preserves quoted and NUL-delimited arguments and batches", async () => {
    expect(
      (await run(["xargs", "-n", "1", "printf", "<%s>\\n"], "'one two' three\\ four\n")).out,
    ).toBe("<one two>\n<three four>\n");
    expect(
      (await run(["xargs", "-0", "-n", "1", "printf", "<%s>\\n"], "one\ntwo\0three four\0")).out,
    ).toBe("<one\ntwo>\n<three four>\n");
    expect((await run(["xargs", "-I", "{}", "printf", "item={}\\n"], "one two\nthree\n")).out).toBe(
      "item=one two\nitem=three\n",
    );
  });
  test("child commands inherit cwd, environment and the selected PATH", async () => {
    expect((await run(["xargs", "-n", "1", "busybox", "pwd"], "\n")).out).toBe("/Home\n");
    expect(
      (await run(["xargs", "printenv", "TEST_VALUE"], "", undefined, { TEST_VALUE: "inherited" }))
        .out,
    ).toBe("inherited\n");
    expect((await run(["xargs", "/bin/echo"], "hello")).out).toBe("hello\n");
    expect((await run(["xargs", "echo"], "hello", undefined, { PATH: "/missing" })).code).toBe(127);
  });
  test("xargs distinguishes missing commands, child failure and empty input", async () => {
    expect((await run(["xargs", "missing-command"], "arg")).code).toBe(127);
    expect((await run(["xargs", "false"], "arg")).code).toBe(123);
    expect((await run(["xargs", "-r", "missing-command"], "")).code).toBe(0);
    expect((await run(["xargs", "-P", "2", "echo"], "arg")).code).not.toBe(0);
  });
  test("find -exec supports individual and batched execution", async () => {
    const mem = MemVfs.from({ Home: { "one.txt": "one", "two.txt": "two" } });
    expect((await run(["find", ".", "-type", "f", "-exec", "cat", "{}", ";"], "", mem)).out).toBe(
      "onetwo",
    );
    expect((await run(["find", ".", "-type", "f", "-exec", "cat", "{}", "+"], "", mem)).out).toBe(
      "onetwo",
    );
  });
  test("xargs -o passes the actual terminal descriptor to its child", async () => {
    let reads = 0;
    const result = await run(
      ["xargs", "-o", "-I{}", "head", "-c", "1"],
      "item\n",
      undefined,
      {},
      {
        read: async () => (++reads === 1 ? enc.encode("K") : null),
        write: () => {},
      },
    );
    expect(result.code).toBe(0);
    expect(result.out).toBe("K");
    expect(reads).toBe(1);
  });
  test("xargs stops on child exit 255 and reports 124", async () => {
    const result = await run(
      ["xargs", "-n", "1", "awk", 'BEGIN { print "called"; exit 255 }'],
      "one two",
    );
    expect(result.code).toBe(124);
    expect(result.out).toBe("called\n");
  });
  test("cancelling the parent terminates a child blocked on terminal input", async () => {
    const kernel = createKernel({
      wasiRunner: makeWorkerBinRunner({
        packages,
        asyncVfs: toAsyncVfs(MemVfs.from({ Home: {} })),
      }),
    });
    const stdin = kernel.pipe();
    stdin.write(enc.encode("item\n"));
    stdin.end();
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const process = kernel.spawn({
      argv: ["xargs", "-I{}", "head", "-c", "1", "/dev/tty"],
      env: { PATH: "/bin" },
      cwd: "/Home",
      stdin,
      stdinIsTty: false,
      terminal: {
        read: () => {
          entered();
          return new Promise(() => {});
        },
        write: () => {},
      },
    });
    await reading;
    kernel.kill(process.pid, "SIGINT");
    expect(await process.wait()).toBe(130);
  });
  test("env replaces the command with its modified environment", async () => {
    const result = await run(["env", "-i", "PATH=/bin", "ONLY=child", "printenv"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("ONLY=child\n");
    expect(result.out).not.toContain("HOME=");
    expect((await run(["env", "missing-command"])).code).toBe(127);
  });
  test("nested sequential commands have fresh memory and preserve output", async () => {
    expect((await run(["xargs", "busybox", "xargs", "echo"], "")).out).toBe("\n");
  });
});
