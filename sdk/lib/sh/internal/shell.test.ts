// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createShell } from "./index.ts";
import { createKernel } from "../../sdk/system/kernel.ts";
import { MemVfs } from "../../sdk/system/kernel/internal/wasi/sync-vfs.ts";
import { installHostCommands } from "../../sdk/system/commands.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

/** Kernel pre-loaded with WASI-stand-in commands (never end their stdout). */
function setupKernel() {
  const k = createKernel();
  k.register("echo", ({ argv, stdout }) => {
    stdout.write(enc(argv.slice(1).join(" ") + "\n"));
    return 0;
  });
  k.register("greet", ({ stdout }) => {
    stdout.write(enc("GREETING\n"));
    return 0;
  });
  k.register("upper", async ({ stdin, stdout }) => {
    stdout.write(enc(dec(await stdin.readAll()).toUpperCase()));
    return 0;
  });
  k.register("printenv1", ({ env, stdout }) => {
    stdout.write(enc((env.FOO ?? "") + "\n"));
    return 0;
  });
  return k;
}

function memShellVfs(mem) {
  return {
    stat: async (p) => mem.stat(p),
    read: async (p) => mem.read(p, 0),
    write: async (p, bytes) => {
      if (mem.stat(p)) mem.truncate(p, 0);
      mem.write(p, 0, bytes);
    },
    append: async (p, bytes) => mem.write(p, mem.stat(p)?.size ?? 0, bytes),
    list: async (p) => mem.list(p),
  };
}

/** Build a shell over fresh in-memory streams; collect terminal output. */
async function makeShell(over = {}) {
  const kernel = over.kernel ?? setupKernel();
  const mem = over.mem ?? MemVfs.from({ Home: {}, tmp: {} });
  const input = kernel.pipe();
  const output = kernel.pipe();
  const out = [];
  output.onData((b) => out.push(dec(b)));
  const sh = await createShell({
    input,
    output,
    kernel,
    vfs: memShellVfs(mem),
    env: { HOME: "/Home", USER: "eric" },
    ...over.opts,
  });
  return { sh, input, output, mem, kernel, text: () => out.join("") };
}

/** Feed a script (ending in exit/EOF) and wait for the REPL to finish. */
async function drive(h, script) {
  h.input.write(enc(script));
  await h.sh.done;
  return h.text();
}

describe("REPL over a byte duplex", () => {
  test("runs a command and shows its output", async () => {
    const h = await makeShell();
    const out = await drive(h, "greet\nexit\n");
    expect(out).toContain("GREETING");
    expect(h.sh.scope.exitRequested.code).toBe(0);
  });

  test("^D at the prompt ends the session", async () => {
    const h = await makeShell();
    h.input.write(Uint8Array.of(0x04));
    await h.sh.done; // resolves (EOF)
    expect(true).toBe(true);
  });

  test("a pipeline runs through the REPL", async () => {
    const h = await makeShell();
    expect(await drive(h, "echo hello | upper\nexit\n")).toContain("HELLO");
  });

  test("multi-line (PS2) command", async () => {
    const h = await makeShell();
    const out = await drive(h, "for x in a b\ndo echo $x\ndone\nexit\n");
    expect(out).toContain("a\nb");
  });
});

describe("intrinsics wired into the REPL", () => {
  test("cd changes the shell cwd (validated via the VFS)", async () => {
    const h = await makeShell();
    await drive(h, "cd /tmp\nexit\n");
    expect(h.sh.scope.cwd).toBe("/tmp");
  });

  test("cd to a missing dir reports an error and stays put", async () => {
    const h = await makeShell();
    const out = await drive(h, "cd /nope\nexit\n");
    expect(out).toContain("No such file or directory");
    expect(h.sh.scope.cwd).toBe("/Home");
  });

  test("export makes a var visible to spawned commands' env", async () => {
    const h = await makeShell();
    expect(await drive(h, "export FOO=bar\nprintenv1\nexit\n")).toContain("bar");
  });

  test("open routes through the kernel-registered host command", async () => {
    const opened = [];
    const kernel = setupKernel();
    installHostCommands(kernel, { open: async (t) => opened.push(t), quit: async () => {} });
    const h = await makeShell({ kernel });
    await drive(h, "open calc\nexit\n");
    expect(opened).toEqual(["calc"]);
  });
});

describe("runLine (scripted, no tty)", () => {
  test("runs a single line and returns its status", async () => {
    const h = await makeShell();
    expect(await h.sh.runLine("greet")).toBe(0);
    expect(h.text()).toContain("GREETING");
    h.sh.stop();
    h.input.write(Uint8Array.of(0x04));
    await h.sh.done;
  });

  test("redirection writes to the VFS; command substitution captures", async () => {
    const h = await makeShell();
    await h.sh.runLine("echo saved > /Home/f.txt");
    expect(dec(h.mem.read("/Home/f.txt", 0))).toBe("saved\n");
    await h.sh.runLine("echo $(echo inner)");
    expect(h.text()).toContain("inner");
    h.sh.stop();
    h.input.write(Uint8Array.of(0x04));
    await h.sh.done;
  });

  test("a syntax error is reported, non-fatal", async () => {
    const h = await makeShell();
    expect(await h.sh.runLine("| oops")).toBe(2);
    expect(h.text()).toContain("syntax error");
    h.sh.stop();
    h.input.write(Uint8Array.of(0x04));
    await h.sh.done;
  });
});
