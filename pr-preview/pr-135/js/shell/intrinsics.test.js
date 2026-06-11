// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createIntrinsics } from "./intrinsics.js";
import { makeScope } from "./exec.js";

const dec = (b) => new TextDecoder().decode(b);

function fakeIo() {
  const o = [];
  const e = [];
  return {
    stdout: { write: (b) => o.push(dec(b)) },
    stderr: { write: (b) => e.push(dec(b)) },
    out: () => o.join(""),
    err: () => e.join(""),
  };
}

async function call(m, name, argv, { scope, io, ...rest } = {}) {
  scope ??= makeScope({ cwd: "/Home", vars: { HOME: "/Home" } });
  io ??= fakeIo();
  const code = await m.get(name)({ scope, argv: [name, ...argv], io, ...rest });
  return { code, scope, io };
}

describe("cd", () => {
  test("changes cwd, tracks PWD/OLDPWD", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ cwd: "/Home", vars: { HOME: "/Home" } });
    await call(m, "cd", ["/tmp"], { scope });
    expect(scope.cwd).toBe("/tmp");
    expect(scope.vars.PWD).toBe("/tmp");
    expect(scope.vars.OLDPWD).toBe("/Home");
  });
  test("cd - returns to OLDPWD and echoes", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ cwd: "/Home", vars: { HOME: "/Home", OLDPWD: "/tmp" } });
    const { io } = await call(m, "cd", ["-"], { scope });
    expect(scope.cwd).toBe("/tmp");
    expect(io.out()).toBe("/tmp\n");
  });
  test("no arg goes HOME; relative resolves against cwd", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ cwd: "/Home/sub", vars: { HOME: "/Home" } });
    await call(m, "cd", [], { scope });
    expect(scope.cwd).toBe("/Home");
    await call(m, "cd", ["sub/deep"], { scope });
    expect(scope.cwd).toBe("/Home/sub/deep");
  });
  test("validates against vfs when provided", async () => {
    const vfs = {
      stat: async (p) => (p === "/ok" ? { type: "dir" } : p === "/file" ? { type: "file" } : null),
    };
    const m = createIntrinsics({ vfs });
    const scope = makeScope({ cwd: "/", vars: {} });
    expect((await call(m, "cd", ["/missing"], { scope })).code).toBe(1);
    expect(scope.cwd).toBe("/");
    const r = await call(m, "cd", ["/file"], { scope });
    expect(r.code).toBe(1);
    expect(r.io.err()).toContain("Not a directory");
    expect((await call(m, "cd", ["/ok"], { scope })).code).toBe(0);
    expect(scope.cwd).toBe("/ok");
  });
});

describe("export / unset", () => {
  test("export NAME=val sets + exports", async () => {
    const m = createIntrinsics();
    const { scope } = await call(m, "export", ["FOO=bar"]);
    expect(scope.vars.FOO).toBe("bar");
    expect(scope.exported.has("FOO")).toBe(true);
  });
  test("export NAME marks an existing var exported", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ vars: { X: "1" } });
    await call(m, "export", ["X"], { scope });
    expect(scope.exported.has("X")).toBe(true);
  });
  test("unset removes var + export", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ vars: { X: "1" }, exported: ["X"] });
    await call(m, "unset", ["X"], { scope });
    expect("X" in scope.vars).toBe(false);
    expect(scope.exported.has("X")).toBe(false);
  });
});

describe("alias / unalias", () => {
  test("define, list, and remove aliases", async () => {
    const m = createIntrinsics();
    const scope = makeScope();
    await call(m, "alias", ["ll=ls -la"], { scope });
    expect(scope.aliases.ll).toBe("ls -la");
    const listed = await call(m, "alias", [], { scope });
    expect(listed.io.out()).toContain("alias ll='ls -la'");
    await call(m, "unalias", ["ll"], { scope });
    expect(scope.aliases.ll).toBeUndefined();
  });
});

describe("exit / : / true / false", () => {
  test("exit sets exitRequested with the code", async () => {
    const m = createIntrinsics();
    const { code, scope } = await call(m, "exit", ["3"]);
    expect(code).toBe(3);
    expect(scope.exitRequested).toEqual({ code: 3 });
  });
  test("exit with no arg uses $?", async () => {
    const m = createIntrinsics();
    const scope = makeScope({ status: 5 });
    expect((await call(m, "exit", [], { scope })).code).toBe(5);
  });
  test(": and true → 0, false → 1", async () => {
    const m = createIntrinsics();
    expect((await call(m, ":", [])).code).toBe(0);
    expect((await call(m, "true", [])).code).toBe(0);
    expect((await call(m, "false", [])).code).toBe(1);
  });
});

describe("clear", () => {
  test("emits the clear-screen sequence", async () => {
    const m = createIntrinsics();
    const { io } = await call(m, "clear", []);
    expect(io.out()).toContain("\x1b[2J");
  });
});

describe("type / which", () => {
  const m = () => createIntrinsics({ isExternal: (n) => n === "ls" });
  test("type reports builtin / external / alias / not-found", async () => {
    const scope = makeScope();
    scope.aliases = { ll: "ls -la" };
    expect((await call(m(), "type", ["cd"], { scope })).io.out()).toContain("shell builtin");
    expect((await call(m(), "type", ["ls"], { scope })).io.out()).toContain("/bin/ls");
    expect((await call(m(), "type", ["ll"], { scope })).io.out()).toContain("aliased to");
    const nf = await call(m(), "type", ["bogus"], { scope });
    expect(nf.code).toBe(1);
    expect(nf.io.err()).toContain("not found");
  });
  test("which finds builtins + externals", async () => {
    expect((await call(m(), "which", ["cd"])).io.out()).toContain("shell built-in");
    expect((await call(m(), "which", ["ls"])).io.out()).toContain("/bin/ls");
    expect((await call(m(), "which", ["bogus"])).code).toBe(1);
  });
});

describe("open / quit (desktop handoff)", () => {
  test("open routes to the desktop dep", async () => {
    const calls = [];
    const m = createIntrinsics({
      desktop: { open: async (t, a) => calls.push(["open", t, a]), quit: async () => {} },
    });
    expect((await call(m, "open", ["calc"])).code).toBe(0);
    expect(calls).toEqual([["open", "calc", []]]);
  });
  test("quit routes to the desktop dep", async () => {
    const calls = [];
    const m = createIntrinsics({
      desktop: { open: async () => {}, quit: async (t) => calls.push(t) },
    });
    await call(m, "quit", ["doom"]);
    expect(calls).toEqual(["doom"]);
  });
  test("without a desktop dep they fail gracefully", async () => {
    const m = createIntrinsics();
    const r = await call(m, "open", ["calc"]);
    expect(r.code).toBe(1);
    expect(r.io.err()).toContain("not supported");
  });
});

describe("job-control stubs (v1 foreground-only)", () => {
  test("jobs is a no-op; fg/bg report no job control", async () => {
    const m = createIntrinsics();
    expect((await call(m, "jobs", [])).code).toBe(0);
    expect((await call(m, "fg", [])).code).toBe(1);
    expect((await call(m, "bg", [])).io.err()).toContain("no job control");
  });
});
