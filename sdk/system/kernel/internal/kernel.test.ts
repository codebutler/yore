// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createKernel } from "../../kernel.ts";
import { Stream } from "./stream.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);
const tick = () => Promise.resolve();

describe("kernel spawn — builtins", () => {
  test("runs a builtin and resolves its exit code", async () => {
    const k = createKernel();
    k.register("ok", () => 0);
    k.register("bad", () => 3);
    expect(await k.spawn({ argv: ["ok"] }).wait()).toBe(0);
    expect(await k.spawn({ argv: ["bad"] }).wait()).toBe(3);
  });

  test("builtin receives argv/env/cwd in its ctx", async () => {
    const k = createKernel();
    let seen;
    k.register("probe", (ctx) => {
      seen = { argv: ctx.argv, env: ctx.env, cwd: ctx.cwd };
      return 0;
    });
    await k.spawn({ argv: ["probe", "a", "b"], env: { X: "1" }, cwd: "/Home" }).wait();
    expect(seen).toEqual({ argv: ["probe", "a", "b"], env: { X: "1" }, cwd: "/Home" });
  });

  test("builtin can read stdin and write stdout", async () => {
    const k = createKernel();
    k.register("up", async ({ stdin, stdout }) => {
      const all = dec(await stdin.readAll());
      stdout.write(enc(all.toUpperCase()));
      stdout.end();
      return 0;
    });
    const stdin = new Stream();
    const stdout = new Stream();
    stdin.write(enc("hello"));
    stdin.end();
    await k.spawn({ argv: ["up"], stdin, stdout }).wait();
    expect(dec(await stdout.readAll())).toBe("HELLO");
  });

  test("a builtin that throws exits 1 and reports to stderr", async () => {
    const k = createKernel();
    k.register("boom", () => {
      throw new Error("kaboom");
    });
    const stderr = new Stream();
    const code = await k.spawn({ argv: ["boom"], stderr }).wait();
    expect(code).toBe(1);
    stderr.end();
    expect(dec(await stderr.readAll())).toContain("kaboom");
  });
});

describe("kernel spawn — resolution", () => {
  test("unknown command exits 127 with command-not-found", async () => {
    const k = createKernel();
    const stderr = new Stream();
    const code = await k.spawn({ argv: ["nope"], stderr }).wait();
    expect(code).toBe(127);
    stderr.end();
    expect(dec(await stderr.readAll())).toContain("command not found");
  });

  test("falls back to the wasiRunner when no builtin matches", async () => {
    let ran = null;
    const k = createKernel({
      wasiRunner: (ctx) => {
        ran = ctx.argv[0];
        return 0;
      },
    });
    expect(await k.spawn({ argv: ["ls", "/Home"] }).wait()).toBe(0);
    expect(ran).toBe("ls");
  });

  test("builtins win over the wasiRunner", async () => {
    let wasiCalled = false;
    const k = createKernel({ wasiRunner: () => ((wasiCalled = true), 0) });
    k.register("echo", () => 0);
    await k.spawn({ argv: ["echo"] }).wait();
    expect(wasiCalled).toBe(false);
  });

  test("spawn with empty argv throws", () => {
    const k = createKernel();
    expect(() => k.spawn({ argv: [] })).toThrow();
  });
});

describe("kernel pipes (concurrent stages)", () => {
  test("producer | consumer streams through one pipe", async () => {
    const k = createKernel();
    k.register("producer", ({ stdout }) => {
      stdout.write(enc("piped data"));
      stdout.end();
      return 0;
    });
    k.register("consumer", async ({ stdin, stdout }) => {
      stdout.write(await stdin.readAll());
      stdout.end();
      return 0;
    });
    const conduit = k.pipe();
    const out = new Stream();
    const a = k.spawn({ argv: ["producer"], stdout: conduit });
    const b = k.spawn({ argv: ["consumer"], stdin: conduit, stdout: out });
    await Promise.all([a.wait(), b.wait()]);
    expect(dec(await out.readAll())).toBe("piped data");
  });
});

describe("kernel signals", () => {
  test("SIGINT cooperatively cancels a builtin that observes abort", async () => {
    const k = createKernel();
    k.register(
      "waiter",
      ({ signal }) =>
        new Promise((res) => {
          if (signal.aborted) return res(130);
          signal.addEventListener("abort", () => res(130));
        }),
    );
    const p = k.spawn({ argv: ["waiter"] });
    await tick();
    k.kill(p.pid, "SIGINT");
    expect(await p.wait()).toBe(130);
  });

  test("SIGKILL preempts a hung builtin (exit 137)", async () => {
    const k = createKernel();
    k.register("hang", () => new Promise(() => {}));
    const p = k.spawn({ argv: ["hang"] });
    await tick();
    k.kill(p.pid, "SIGKILL");
    expect(await p.wait()).toBe(137);
    expect(p.status).toEqual({ state: "signaled", signal: "SIGKILL" });
  });

  test("killpg signals every process in the group", async () => {
    const k = createKernel();
    k.register("hang", () => new Promise(() => {}));
    const a = k.spawn({ argv: ["hang"], pgid: 100 });
    const b = k.spawn({ argv: ["hang"], pgid: 100 });
    const other = k.spawn({ argv: ["hang"], pgid: 200 });
    await tick();
    k.killpg(100, "SIGKILL");
    expect(await a.wait()).toBe(137);
    expect(await b.wait()).toBe(137);
    expect(other.status).toEqual({ state: "running" });
  });
});

describe("kernel process table", () => {
  test("list() shows running processes; isActive() tracks them", async () => {
    const k = createKernel();
    expect(k.isActive()).toBe(false);
    let release;
    k.register("hold", () => new Promise((r) => (release = r)));
    const p = k.spawn({ argv: ["hold"] });
    await tick();
    expect(k.isActive()).toBe(true);
    expect(k.list().map((x) => x.pid)).toEqual([p.pid]);
    release(0);
    await p.wait();
    expect(k.isActive()).toBe(false);
  });

  test("reap() drops a settled process from the table", async () => {
    const k = createKernel();
    k.register("ok", () => 0);
    const p = k.spawn({ argv: ["ok"] });
    await p.wait();
    expect(k.get(p.pid)).toBe(p);
    expect(k.reap(p.pid)).toBe(true);
    expect(k.get(p.pid)).toBeNull();
  });

  test("wait(pid) resolves null for an unknown pid", async () => {
    const k = createKernel();
    expect(await k.wait(999)).toBeNull();
  });

  test("quit() SIGKILLs everything", async () => {
    const k = createKernel();
    k.register("hang", () => new Promise(() => {}));
    const a = k.spawn({ argv: ["hang"] });
    const b = k.spawn({ argv: ["hang"] });
    await tick();
    k.quit();
    expect(await a.wait()).toBe(137);
    expect(await b.wait()).toBe(137);
    expect(k.isActive()).toBe(false);
  });
});

describe("kernel onChange + devices", () => {
  test("onChange fires on spawn and on exit", async () => {
    let changes = 0;
    const k = createKernel({ onChange: () => changes++ });
    k.register("ok", () => 0);
    const before = changes;
    await k.spawn({ argv: ["ok"] }).wait();
    await tick();
    expect(changes).toBeGreaterThan(before + 1); // spawn + finish
  });

  test("openDev exposes the devfs", async () => {
    const k = createKernel();
    expect(await k.openDev("null").read()).toBeNull();
  });
});
