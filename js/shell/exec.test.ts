// @ts-nocheck
import { test, expect, describe, beforeAll } from "bun:test";
import { initParser, parseScript } from "./parser.ts";
import { exec, makeScope } from "./exec.ts";
import { createKernel } from "../../sdk/system/kernel.ts";
import { MemVfs } from "../../sdk/system/kernel/internal/wasi/sync-vfs.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

beforeAll(async () => {
  await initParser();
});

/** A MemVfs adapter matching exec's vfs hook (read/write/append/list). */
function vfsHook(mem) {
  return {
    read: async (p) => mem.read(p, 0),
    write: async (p, bytes) => {
      if (mem.stat(p)) mem.truncate(p, 0);
      mem.write(p, 0, bytes);
    },
    append: async (p, bytes) => mem.write(p, mem.stat(p)?.size ?? 0, bytes),
    list: async (p) => mem.list(p),
  };
}

/** A kernel pre-loaded with a few WASI-stand-in "external" commands (they must
 * NOT end their stdout — exec owns stream lifecycle). */
function setupKernel() {
  const k = createKernel();
  k.register("echo", ({ argv, stdout }) => {
    stdout.write(enc(argv.slice(1).join(" ") + "\n"));
    return 0;
  });
  k.register("printf", ({ argv, stdout }) => {
    stdout.write(enc(argv.slice(1).join("")));
    return 0;
  });
  k.register("cat", async ({ stdin, stdout }) => {
    stdout.write(await stdin.readAll());
    return 0;
  });
  k.register("upper", async ({ stdin, stdout }) => {
    stdout.write(enc(dec(await stdin.readAll()).toUpperCase()));
    return 0;
  });
  k.register("warn", ({ argv, stderr }) => {
    stderr.write(enc(argv.slice(1).join(" ") + "\n"));
    return 0;
  });
  k.register("true", () => 0);
  k.register("false", () => 1);
  return k;
}

/** Shell intrinsics (the in-scope JS builtins; cd/export/pwd here are fakes
 * standing in for step 5d's real ones). */
function intrinsics() {
  const m = new Map();
  m.set("cd", ({ scope, argv }) => {
    scope.cwd = argv[1] ?? "/";
    return 0;
  });
  m.set("pwd", ({ scope, io }) => {
    io.stdout.write(enc(scope.cwd + "\n"));
    return 0;
  });
  m.set("export", ({ scope, argv }) => {
    const [k, v = ""] = argv[1].split("=");
    scope.vars[k] = v;
    scope.exported.add(k);
    return 0;
  });
  return m;
}

function endedStream(kernel) {
  const s = kernel.pipe();
  s.end();
  return s;
}

/** Parse + run `src`, capturing stdout/stderr + final status + scope. */
async function run(src, opts = {}) {
  const kernel = opts.kernel ?? setupKernel();
  const mem = opts.mem ?? new MemVfs();
  const scope = opts.scope ?? makeScope({ cwd: "/Home" });
  const builtins = opts.builtins ?? intrinsics();
  const tree = parseScript(src);
  const out = kernel.pipe();
  const err = kernel.pipe();
  const ctx = {
    scope,
    kernel,
    builtins,
    vfs: vfsHook(mem),
    home: () => "/Home/eric",
    io: { stdin: endedStream(kernel), stdout: out, stderr: err },
    tty: opts.tty,
  };
  try {
    const status = await exec(tree.rootNode, ctx);
    out.end();
    err.end();
    return {
      status,
      stdout: dec(await out.readAll()),
      stderr: dec(await err.readAll()),
      scope,
      mem,
    };
  } finally {
    tree.delete();
  }
}

describe("simple commands", () => {
  test("runs an external command and captures stdout", async () => {
    const r = await run("echo hello world");
    expect(r.stdout).toBe("hello world\n");
    expect(r.status).toBe(0);
  });
  test("exit codes propagate", async () => {
    expect((await run("true")).status).toBe(0);
    expect((await run("false")).status).toBe(1);
  });
  test("unknown command → 127 + command not found on stderr", async () => {
    const r = await run("nope");
    expect(r.status).toBe(127);
    expect(r.stderr).toContain("command not found");
  });
});

describe("sequencing & logic", () => {
  test("; runs both", async () => {
    expect((await run("echo a; echo b")).stdout).toBe("a\nb\n");
  });
  test("&& short-circuits on failure", async () => {
    expect((await run("true && echo yes")).stdout).toBe("yes\n");
    expect((await run("false && echo no")).stdout).toBe("");
  });
  test("|| runs only on failure", async () => {
    expect((await run("false || echo rescued")).stdout).toBe("rescued\n");
    expect((await run("true || echo no")).stdout).toBe("");
  });
  test("a && b || c chains by precedence", async () => {
    expect((await run("false && echo a || echo b")).stdout).toBe("b\n");
  });
});

describe("pipelines", () => {
  test("two stages stream through a pipe", async () => {
    expect((await run("echo hello | upper")).stdout).toBe("HELLO\n");
  });
  test("three stages", async () => {
    expect((await run("echo hi | cat | upper")).stdout).toBe("HI\n");
  });
  test("status is the last stage", async () => {
    expect((await run("true | false")).status).toBe(1);
    expect((await run("false | true")).status).toBe(0);
  });
});

describe("redirection", () => {
  test("> writes (truncating) to a VFS file", async () => {
    const r = await run("echo hi > /Home/out.txt", { mem: MemVfs.from({ Home: {} }) });
    expect(r.stdout).toBe("");
    expect(dec(r.mem.read("/Home/out.txt", 0))).toBe("hi\n");
  });
  test(">> appends", async () => {
    const mem = MemVfs.from({ Home: { "log.txt": "one\n" } });
    await run("echo two >> /Home/log.txt", { mem });
    expect(dec(mem.read("/Home/log.txt", 0))).toBe("one\ntwo\n");
  });
  test("< reads stdin from a file", async () => {
    const mem = MemVfs.from({ Home: { "in.txt": "from file" } });
    expect((await run("cat < /Home/in.txt", { mem })).stdout).toBe("from file");
  });
  test("relative redirect targets resolve against cwd", async () => {
    const mem = MemVfs.from({ Home: {} });
    await run("echo hi > out.txt", { mem, scope: makeScope({ cwd: "/Home" }) });
    expect(dec(mem.read("/Home/out.txt", 0))).toBe("hi\n");
  });
  test("2>&1 merges stderr into stdout", async () => {
    const r = await run("warn oops 2>&1");
    expect(r.stdout).toBe("oops\n");
    expect(r.stderr).toBe("");
  });
});

describe("variables & expansion flow", () => {
  test("assignment then expansion", async () => {
    expect((await run("X=hi; echo $X")).stdout).toBe("hi\n");
  });
  test("export makes a var visible to expansion", async () => {
    expect((await run("export FOO=bar; echo $FOO")).stdout).toBe("bar\n");
  });
  test("command substitution", async () => {
    expect((await run("echo $(echo inner)")).stdout).toBe("inner\n");
  });
  test("globbing against the VFS", async () => {
    const mem = MemVfs.from({ Home: { "a.txt": "", "b.txt": "", "c.md": "" } });
    expect((await run("echo *.txt", { mem })).stdout).toBe("a.txt b.txt\n");
  });
});

describe("intrinsics & subshell scope", () => {
  test("cd mutates the shell scope", async () => {
    const r = await run("cd /tmp; pwd");
    expect(r.stdout).toBe("/tmp\n");
    expect(r.scope.cwd).toBe("/tmp");
  });
  test("a subshell's cd does NOT leak to the parent", async () => {
    const r = await run("(cd /tmp); pwd");
    expect(r.stdout).toBe("/Home\n");
    expect(r.scope.cwd).toBe("/Home");
  });
  test("{ …; } runs in the current scope (cd leaks)", async () => {
    const r = await run("{ cd /tmp; }; pwd");
    expect(r.scope.cwd).toBe("/tmp");
  });
});

describe("control flow", () => {
  test("if / else", async () => {
    expect((await run("if true; then echo Y; else echo N; fi")).stdout).toBe("Y\n");
    expect((await run("if false; then echo Y; else echo N; fi")).stdout).toBe("N\n");
  });
  test("elif", async () => {
    expect((await run("if false; then echo a; elif true; then echo b; fi")).stdout).toBe("b\n");
  });
  test("for … in", async () => {
    expect((await run("for x in a b c; do echo $x; done")).stdout).toBe("a\nb\nc\n");
  });
  test("while with a stateful condition", async () => {
    const builtins = intrinsics();
    let n = 3;
    builtins.set("countdown", () => (n > 0 ? (n--, 0) : 1));
    expect((await run("while countdown; do echo tick; done", { builtins })).stdout).toBe(
      "tick\ntick\ntick\n",
    );
  });
  test("negation inverts status", async () => {
    expect((await run("! false")).status).toBe(0);
    expect((await run("! true")).status).toBe(1);
  });
});

describe("fullscreen spawn env (vi winsize, #119)", () => {
  // A kernel whose wasiRunner just captures the env the spawned command gets.
  function capturingKernel(captured) {
    const k = createKernel();
    k.setWasiRunner((ctx) => {
      captured.env = ctx.env;
      return Promise.resolve(0);
    });
    return k;
  }
  const tty = { isFullscreen: (argv) => argv[0] === "vi" };
  const sizedScope = () =>
    makeScope({
      cwd: "/Home",
      vars: { COLUMNS: "100", LINES: "30" },
      exported: ["COLUMNS", "LINES"],
    });

  test("auto-exported COLUMNS/LINES are stripped from a fullscreen spawn", async () => {
    const captured = {};
    await run("vi f.txt", { kernel: capturingKernel(captured), scope: sizedScope(), tty });
    // BusyBox prefers the env over a successful ioctl(TIOCGWINSZ); the live
    // size rides ctx.winsize instead, so the exported snapshot must not leak.
    expect(captured.env.COLUMNS).toBeUndefined();
    expect(captured.env.LINES).toBeUndefined();
  });

  test("an explicit command-line COLUMNS=… assignment survives", async () => {
    const captured = {};
    await run("COLUMNS=42 vi f.txt", {
      kernel: capturingKernel(captured),
      scope: sizedScope(),
      tty,
    });
    expect(captured.env.COLUMNS).toBe("42"); // deliberate user override — honored
    expect(captured.env.LINES).toBeUndefined(); // still stripped
  });

  test("ordinary commands keep the exported COLUMNS/LINES", async () => {
    const captured = {};
    await run("ls", { kernel: capturingKernel(captured), scope: sizedScope(), tty });
    // ls has no ioctl path under WASI — the env is its only width source.
    expect(captured.env.COLUMNS).toBe("100");
    expect(captured.env.LINES).toBe("30");
  });
});
