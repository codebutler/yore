// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { Process, SIGNUM } from "./process.js";
import { Stream } from "./stream.js";

function mkProc(overrides = {}) {
  return new Process({
    pid: 1,
    pgid: 1,
    argv: ["x"],
    env: {},
    cwd: "/",
    kind: "builtin",
    fds: [new Stream(), new Stream(), new Stream()],
    ...overrides,
  });
}

describe("Process lifecycle", () => {
  test("starts running with a pending wait()", async () => {
    const p = mkProc();
    expect(p.status).toEqual({ state: "running" });
    let settled = false;
    p.wait().then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  test("_finish(exited) settles wait with the code", async () => {
    const p = mkProc();
    p._finish({ state: "exited", code: 42 });
    expect(await p.wait()).toBe(42);
    expect(p.settled).toBe(true);
  });

  test("a second _finish is ignored", async () => {
    const p = mkProc();
    p._finish({ state: "exited", code: 1 });
    p._finish({ state: "exited", code: 99 });
    expect(await p.wait()).toBe(1);
  });

  test("fd accessors map to stdin/stdout/stderr", () => {
    const fds = [new Stream(), new Stream(), new Stream()];
    const p = mkProc({ fds });
    expect(p.stdin).toBe(fds[0]);
    expect(p.stdout).toBe(fds[1]);
    expect(p.stderr).toBe(fds[2]);
  });
});

describe("Process signals", () => {
  test("SIGKILL settles signaled with 128+9", async () => {
    const p = mkProc();
    p.signal("SIGKILL");
    expect(p.status).toEqual({ state: "signaled", signal: "SIGKILL" });
    expect(await p.wait()).toBe(128 + SIGNUM.SIGKILL);
  });

  test("SIGINT aborts the cooperative signal but does not settle", async () => {
    const p = mkProc();
    expect(p.abortSignal.aborted).toBe(false);
    p.signal("SIGINT");
    expect(p.abortSignal.aborted).toBe(true);
    expect(p.settled).toBe(false); // builtin must observe + return itself
  });

  test("SIGTSTP stops, SIGCONT resumes", () => {
    const p = mkProc();
    p.signal("SIGTSTP");
    expect(p.status).toEqual({ state: "stopped" });
    p.signal("SIGCONT");
    expect(p.status).toEqual({ state: "running" });
  });

  test("signals are ignored once settled", () => {
    const p = mkProc();
    p._finish({ state: "exited", code: 0 });
    p.signal("SIGKILL");
    expect(p.status).toEqual({ state: "exited", code: 0 });
  });

  test("SIGWINCH is delivered with no state change", () => {
    const p = mkProc();
    p.signal("SIGWINCH");
    expect(p.status).toEqual({ state: "running" });
  });
});

describe("Process kill hook (wasi)", () => {
  test("SIGKILL invokes the onKill hook", () => {
    const p = mkProc();
    let killed = null;
    p.setOnKill((sig) => (killed = sig));
    p.signal("SIGKILL");
    expect(killed).toBe("SIGKILL");
  });

  test("a wasi process with an onKill is terminated by SIGINT", async () => {
    const p = mkProc({ kind: "wasi" });
    let killed = null;
    p.setOnKill((sig) => (killed = sig));
    p.signal("SIGINT");
    expect(killed).toBe("SIGINT");
    expect(p.status).toEqual({ state: "signaled", signal: "SIGINT" });
    expect(await p.wait()).toBe(128 + SIGNUM.SIGINT);
  });
});
