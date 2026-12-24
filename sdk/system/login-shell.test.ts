import { expect, test } from "bun:test";
import { bindPtyHost, type PtyOptions } from "../platform/pty.ts";
import { hasLoginShell, openLoginShell } from "./login-shell.ts";

test("what a shell says and that it ended are heard by whoever listens later", () => {
  expect(hasLoginShell()).toBe(false);
  expect(() => openLoginShell({ winsize: { cols: 1, rows: 1 } })).toThrow("not bound");
  let options: PtyOptions | undefined;
  const calls: unknown[] = [];
  const release = bindPtyHost({
    openShell(given) {
      options = given;
      return {
        write: (bytes) => calls.push(["write", ...bytes]),
        resize: (size) => calls.push(["resize", size]),
        cwd: () => "/tmp",
        busy: () => true,
        close: () => calls.push(["close"]),
      };
    },
  });
  try {
    expect(hasLoginShell()).toBe(true);
    const shell = openLoginShell({ winsize: { cols: 80, rows: 24 }, cwd: "/home" });
    expect(options).toMatchObject({ cols: 80, rows: 24, cwd: "/home" });
    options?.onData(new Uint8Array([1]));
    const said: number[] = [];
    shell.onData((bytes) => said.push(...bytes));
    options?.onData(new Uint8Array([2]));
    expect(said).toEqual([1, 2]);
    shell.write(new Uint8Array([3]));
    shell.resize(100, 30);
    shell.kill();
    expect(calls).toEqual([["write", 3], ["resize", { cols: 100, rows: 30 }], ["close"]]);
    options?.onExit(null);
    let code: number | null | undefined;
    shell.onExit((value) => {
      code = value;
    });
    expect(code).toBeNull();
  } finally {
    release();
  }
});
