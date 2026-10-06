import { beforeAll, describe, expect, test } from "bun:test";
import { loadCoreutils, makeWorkerBinRunner } from "./coreutils.ts";
import { runWasi, TerminalFd, type TerminalDevice } from "./host.ts";
import { MemVfs, toAsyncVfs } from "./sync-vfs.ts";
import { createKernel } from "../../../kernel.ts";
import {
  createSab,
  createServicer,
  viewsOf,
  encodeRequest,
  decodeResponse,
  OP,
} from "../../futex.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
let pkg: Awaited<ReturnType<typeof loadCoreutils>>;
beforeAll(async () => {
  pkg = await loadCoreutils();
});
function device(text: string) {
  let input = enc.encode(text),
    output = "";
  const terminal: TerminalDevice = {
    read: (n) => {
      const bytes = input.slice(0, n);
      input = input.subarray(n);
      return bytes;
    },
    write: (b) => {
      output += dec.decode(b);
      return b.length;
    },
  };
  return { terminal, output: () => output, remaining: () => dec.decode(input) };
}
function run(args: string[], terminal?: TerminalDevice, stdin = "") {
  let out = "",
    err = "";
  const mem = MemVfs.from({ Home: {} });
  const code = runWasi({
    module: pkg.module,
    argv: ["coreutils", ...args],
    cwd: "/Home",
    syncVfs: mem,
    stdin: enc.encode(stdin),
    stdoutIsTty: false,
    terminal,
    onStdout: (b) => {
      out += dec.decode(b);
    },
    onStderr: (b) => {
      err += dec.decode(b);
    },
  });
  return { code, out, err, mem };
}
describe("WASI controlling terminal device", () => {
  test("/dev/tty input is independent of a process's redirected stdin", () => {
    const tty = device("terminal keys\n");
    const r = run(["head", "-c", "8", "/dev/tty"], tty.terminal, "pipe data\n");
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe("terminal");
    expect(tty.remaining()).toBe(" keys\n");
  });
  test("/dev/tty output reaches the terminal independently of stdout", () => {
    const tty = device("unused keys");
    const r = run(["tee", "/dev/tty"], tty.terminal, "from pipe\n");
    expect(r.code).toBe(0);
    expect(r.out).toBe("from pipe\n");
    expect(tty.output()).toBe("from pipe\n");
    expect(tty.remaining()).toBe("unused keys");
    expect(r.mem.stat("/dev/tty")).toBeNull();
  });
  test("opening without a controlling terminal fails instead of creating a file", () => {
    const r = run(["tee", "/dev/tty"], undefined, "data\n");
    expect(r.code).not.toBe(0);
    expect(r.err).not.toBe("");
    expect(r.mem.stat("/dev/tty")).toBeNull();
  });
  test("the device is listed under /dev and cannot be sought", () => {
    const tty = device("");
    expect(run(["ls", "/dev"], tty.terminal).out).toContain("tty");
    const fd = new TerminalFd(tty.terminal);
    expect(fd.fd_fdstat_get().fdstat.fs_filetype).toBe(2); // WASI character device
    expect(fd.fd_seek().ret).not.toBe(0);
    expect(fd.fd_tell().ret).not.toBe(0);
    fd.fd_close();
    expect(new TerminalFd(tty.terminal).fd_write(enc.encode("still open")).ret).toBe(0);
    expect(tty.output()).toBe("still open");
  });
  test("terminal descriptor rights and zero-length reads do not consume input", () => {
    const tty = device("keys");
    const readOnly = new TerminalFd(tty.terminal, 2n); // WASI RIGHTS_FD_READ
    expect(readOnly.fd_write(enc.encode("no")).ret).not.toBe(0);
    expect(readOnly.fd_read(0).data.length).toBe(0);
    expect(tty.remaining()).toBe("keys");
    expect(new TerminalFd(tty.terminal, 64n).fd_read(1).ret).not.toBe(0);
  });
  test("terminal stdin and opened tty descriptors share read-ahead and polling", async () => {
    const sab = createSab();
    const views = viewsOf(sab);
    let reads = 0;
    const read = async () => (++reads === 1 ? enc.encode("abcd") : null);
    const servicer = createServicer(sab, toAsyncVfs(new MemVfs()), {
      stdin: read,
      stdinIsTty: true,
      terminal: { read, write: () => {}, readable: async () => false },
    });
    const request = async (op: number, argLen = 0) => {
      encodeRequest(views, op, { argLen });
      await servicer.service();
      return decodeResponse(views);
    };
    expect(dec.decode((await request(OP.READ_STDIN, 1)).bytes)).toBe("a");
    expect((await request(OP.POLL_TTY)).wrote).toBe(1);
    expect(dec.decode((await request(OP.READ_TTY, 2)).bytes)).toBe("bc");
    expect(dec.decode((await request(OP.READ_STDIN, 1)).bytes)).toBe("d");
    expect(reads).toBe(1);
    expect((await request(OP.POLL_TTY)).wrote).toBe(0);
  });
  test("real worker terminal writes cross the futex independently of stdout", async () => {
    let ttyOut = "";
    const kernel = createKernel({
      wasiRunner: makeWorkerBinRunner({
        packages: [pkg],
        asyncVfs: toAsyncVfs(MemVfs.from({ Home: {} })),
      }),
    });
    const stdin = kernel.pipe(),
      stdout = kernel.pipe();
    stdin.write(enc.encode("worker data\n"));
    stdin.end();
    const code = await kernel
      .spawn({
        argv: ["tee", "/dev/tty"],
        cwd: "/Home",
        stdin,
        stdout,
        stdinIsTty: false,
        terminal: {
          read: async () => null,
          write: (b) => {
            ttyOut += dec.decode(b);
          },
        },
      })
      .wait();
    stdout.end();
    expect(code).toBe(0);
    expect(ttyOut).toBe("worker data\n");
    expect(dec.decode(await stdout.readAll())).toBe("worker data\n");
  });
  test("real worker reads terminal keys while stdin contains pipe data", async () => {
    const kernel = createKernel({
      wasiRunner: makeWorkerBinRunner({
        packages: [pkg],
        asyncVfs: toAsyncVfs(MemVfs.from({ Home: {} })),
      }),
    });
    const stdin = kernel.pipe(),
      stdout = kernel.pipe();
    stdin.write(enc.encode("pipe bytes"));
    stdin.end();
    let reads = 0;
    const code = await kernel
      .spawn({
        argv: ["head", "-c", "4", "/dev/tty"],
        cwd: "/Home",
        stdin,
        stdout,
        stdinIsTty: false,
        terminal: {
          read: async () => {
            reads++;
            return enc.encode("keys-extra");
          },
          write: () => {},
        },
      })
      .wait();
    stdout.end();
    expect(code).toBe(0);
    expect(reads).toBe(1);
    expect(dec.decode(await stdout.readAll())).toBe("keys");
    expect(dec.decode(await stdin.readAll())).toBe("pipe bytes");
  });
});
