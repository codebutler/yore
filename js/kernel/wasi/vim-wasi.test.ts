// Runs the REAL vendored vim.wasm (Vim 9.2) over a MemVfs — proving `vim`
// works end-to-end through pc's WASI runner, headless, and that the
// non-multicall package wiring passes argv through unchanged.
import { test, expect, describe, beforeAll } from "bun:test";
import { runWasi } from "./host.ts";
import { loadVim } from "./coreutils.ts";
import { MemVfs } from "./sync-vfs.ts";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);

const yore = {
  poll_stdin: () => 0,
  get_winsize: () => (80 << 16) | 24,
};

let PKG: Awaited<ReturnType<typeof loadVim>>;
beforeAll(async () => {
  PKG = await loadVim();
});

function vim(
  mem: InstanceType<typeof MemVfs>,
  argv: string[],
  { cwd = "/Home", env = {} }: { cwd?: string; env?: Record<string, string> } = {},
) {
  let out = "";
  let err = "";
  const code = runWasi({
    module: PKG.module,
    argv: ["vim", ...argv],
    env: {
      HOME: "/Home",
      PWD: cwd,
      TERM: "dumb",
      VIMINIT: "set nocompatible noswapfile",
      ...env,
    },
    cwd,
    syncVfs: mem,
    stdin: new Uint8Array(0),
    onStdout: (b) => {
      out += dec(b);
    },
    onStderr: (b) => {
      err += dec(b);
    },
    extraImports: { yore },
  });
  return { out, err, code };
}

describe("vim.wasm package", () => {
  test("is non-multicall with the single `vim` applet", () => {
    expect(PKG.multicall).toBe(false);
    expect(PKG.argv0).toBe("vim");
    expect(PKG.applets).toEqual(["vim"]);
  });

  test("imports only wasi_snapshot_preview1 + the TUI yore bridges", () => {
    const yoreNames = WebAssembly.Module.imports(PKG.module)
      .filter((i) => i.module === "yore")
      .map((i) => i.name)
      .sort();
    expect(yoreNames).toEqual(["get_winsize", "poll_stdin"]);
    const other = WebAssembly.Module.imports(PKG.module).filter(
      (i) => i.module !== "yore" && i.module !== "wasi_snapshot_preview1",
    );
    expect(other).toEqual([]);
  });
});

describe("real Vim 9.2 over a MemVfs", () => {
  test("vim --version identifies Normal 9.2 compiled by yore", () => {
    const mem = MemVfs.from({ Home: {} });
    const r = vim(mem, ["--version"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("VIM - Vi IMproved 9.2");
    expect(r.out).toContain("Compiled by yore");
    expect(r.out).toContain("Normal version without GUI");
    expect(r.out).toContain("+eval");
    expect(r.out).toContain("++builtin_terms");
  });

  test("ex-mode substitute writes the file", () => {
    const mem = MemVfs.from({ Home: { "t.txt": "hello foo world\n" } });
    const r = vim(mem, [
      "-n",
      "-i",
      "NONE",
      "-e",
      "-s",
      "-c",
      "%s/foo/bar/g",
      "-c",
      "wq",
      "/Home/t.txt",
    ]);
    expect(r.code).toBe(0);
    expect(dec(mem.read("/Home/t.txt"))).toBe("hello bar world\n");
  });
});
