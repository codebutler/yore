// @ts-nocheck
// sh-boot-smoke.test.js — boot the COMMITTED vendor/busybox binaries headless
// (#181): catches a stale/corrupt sh.wasm or a JS↔wasm protocol drift at PR
// time instead of in the browser. runWasi is synchronous over a MemVfs, so
// no worker/futex is needed; the cb imports are stubbed inert (the smoke
// commands are pure builtins / in-binary applets).
import { test, expect, describe } from "bun:test";
import { runWasi } from "./host.ts";
import { MemVfs } from "./sync-vfs.ts";

const dec = new TextDecoder();

async function loadModule(rel) {
  const bytes = await Bun.file(new URL(rel, import.meta.url).pathname).arrayBuffer();
  return WebAssembly.compile(bytes);
}

// Inert cb stubs: the smoke never spawns/forks/connects; -1/0/127 are the
// "can't" codes. busybox.wasm also imports yore.sock_* (telnet); sh.wasm does not.
const cbStubs = {
  spawn: () => 127,
  spawn_pipeline: () => 127,
  spawn_redirect: () => 127,
  fork_run: () => -1,
  fork_capture: () => -1,
  fork_pipeline: () => -1,
  fork_block: () => -1,
  here_fd: () => -1,
  poll_signal: () => 0,
  poll_stdin_ms: () => 0,
  poll_stdin: () => 0,
  poll_fd: () => 0,
  get_winsize: () => 0,
  tty_mode: () => {},
  command_names: () => 0,
  sock_connect: () => -5,
  sock_send: () => -5,
  sock_recv: () => -5,
  sock_close: () => 0,
  sock_poll: () => 0,
  sock_resolve: () => -2,
};

describe("vendor/busybox boot smoke (#181)", () => {
  test("sh.wasm: import surface is exactly the cb bridge ash was built for", async () => {
    const module = await loadModule("../../../../../vendor/busybox/sh.wasm");
    const cb = WebAssembly.Module.imports(module)
      .filter((i) => i.module === "yore")
      .map((i) => i.name)
      .sort();
    expect(cb).toEqual(
      [
        "spawn",
        "spawn_pipeline",
        "spawn_redirect",
        "fork_run",
        "fork_capture",
        "fork_pipeline",
        "fork_block",
        "here_fd",
        "poll_signal",
        "poll_stdin_ms",
        "tty_mode",
        "get_winsize",
        "command_names",
      ].sort(),
    );
    const other = WebAssembly.Module.imports(module).filter(
      (i) => i.module !== "yore" && i.module !== "wasi_snapshot_preview1",
    );
    expect(other).toEqual([]);
  });

  test("sh.wasm: boots and runs a builtin (sh -c 'echo smoke-ok')", async () => {
    const module = await loadModule("../../../../../vendor/busybox/sh.wasm");
    let out = "";
    const code = runWasi({
      module,
      argv: ["sh", "-c", "echo smoke-ok; exit 0"],
      env: { PATH: "/bin", PWD: "/", HOME: "/" },
      cwd: "/",
      syncVfs: new MemVfs(),
      stdin: new Uint8Array(0),
      onStdout: (b) => (out += dec.decode(b)),
      extraImports: { yore: cbStubs },
    });
    expect(code).toBe(0);
    expect(out).toContain("smoke-ok");
  });

  test("sh.wasm: arithmetic + control flow run in-shell", async () => {
    const module = await loadModule("../../../../../vendor/busybox/sh.wasm");
    let out = "";
    const code = runWasi({
      module,
      argv: ["sh", "-c", "x=0; for i in 1 2 3; do x=$((x+i)); done; echo x=$x"],
      env: { PATH: "/bin", PWD: "/", HOME: "/" },
      cwd: "/",
      syncVfs: new MemVfs(),
      stdin: new Uint8Array(0),
      onStdout: (b) => (out += dec.decode(b)),
      extraImports: { yore: cbStubs },
    });
    expect(code).toBe(0);
    expect(out).toContain("x=6");
  });

  test("busybox.wasm: import surface includes vi + telnet cb bridges", async () => {
    const module = await loadModule("../../../../../vendor/busybox/busybox.wasm");
    const cb = WebAssembly.Module.imports(module)
      .filter((i) => i.module === "yore")
      .map((i) => i.name)
      .sort();
    expect(cb).toEqual(
      [
        "poll_stdin",
        "poll_fd",
        "run_command",
        "fd_path",
        "sync",
        "fd_replace",
        "get_winsize",
        "sock_connect",
        "sock_send",
        "sock_recv",
        "sock_close",
        "sock_poll",
        "sock_resolve",
      ].sort(),
    );
  });

  test("busybox.wasm: sed runs over stdin", async () => {
    const module = await loadModule("../../../../../vendor/busybox/busybox.wasm");
    let out = "";
    const code = runWasi({
      module,
      argv: ["busybox", "sed", "s/smoke/SMOKE/"],
      env: { PATH: "/bin", PWD: "/" },
      cwd: "/",
      syncVfs: new MemVfs(),
      stdin: new TextEncoder().encode("a smoke test\n"),
      onStdout: (b) => (out += dec.decode(b)),
      extraImports: { yore: cbStubs },
    });
    expect(code).toBe(0);
    expect(out).toContain("a SMOKE test");
  });
});
