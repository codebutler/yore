#!/usr/bin/env node
// busybox-telnet-mock.mjs — run the committed vendor/busybox/busybox.wasm
// telnet applet under Node's WASI against a MOCK yore.sock_* network. Proves
// getaddrinfo → connect → poll(stdin+net) → read → close for the telnet
// client without a live vnet/telnetd. CI-safe.
//
//   node scripts/e2e/busybox-telnet-mock.mjs

import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import { fileURLToPath } from "node:url";

const BB = fileURLToPath(new URL("../../vendor/busybox/busybox.wasm", import.meta.url));
const dec = new TextDecoder();
const enc = new TextEncoder();

let failures = 0;
/** @param {string} name @param {boolean} ok @param {string} [detail] */
const check = (name, ok, detail) => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

/** @param {string[]} args */
function runTelnet(args) {
  const wasi = new WASI({
    version: "preview1",
    args: ["busybox", "telnet", ...args],
    env: { TERM: "xterm", USER: "eric", HOME: "/Home", COLUMNS: "80", LINES: "24" },
    returnOnExit: true,
  });
  /** @type {Map<number,{rx:Uint8Array,pos:number,eof:boolean}>} */
  const conns = new Map();
  /** @type {WebAssembly.Memory|undefined} */
  let memory;
  const mem = () => {
    if (!memory) throw new Error("WASI mock memory was not initialized");
    return new Uint8Array(memory.buffer);
  };
  /** @param {number} p @param {number} l */
  const readStr = (p, l) => dec.decode(mem().slice(p, p + l));
  const banner = enc.encode("Welcome to mock telnetd\r\n");
  /** @type {{resolve:number,connect:number,send:number,recv:number,close:number,hosts:{host:string,port:number,fd:number}[]}} */
  const log = { resolve: 0, connect: 0, send: 0, recv: 0, close: 0, hosts: [] };

  /** @type {Record<string,(...args:number[])=>number>} */
  const yore = {
    run_command: () => -38,
    fd_path: () => -8,
    sync: () => 52,
    fd_replace: () => 52,
    poll_stdin: () => 0,
    poll_fd: () => 0,
    get_winsize: () => (80 << 16) | 24,
    sock_connect(fd, hostPtr, hostLen, port) {
      log.connect++;
      log.hosts.push({ host: readStr(hostPtr, hostLen), port, fd });
      conns.set(fd, { rx: banner, pos: 0, eof: false });
      return 0;
    },
    sock_send(fd, bufPtr, len) {
      log.send++;
      return len;
    },
    sock_recv(fd, bufPtr, maxlen, _nonblock) {
      const c = conns.get(fd);
      if (!c) return -6;
      if (c.eof) return 0;
      if (c.pos >= c.rx.length) {
        c.eof = true;
        return 0;
      }
      const n = Math.min(maxlen, c.rx.length - c.pos);
      mem().set(c.rx.subarray(c.pos, c.pos + n), bufPtr);
      c.pos += n;
      log.recv++;
      return n;
    },
    sock_close(fd) {
      log.close++;
      conns.delete(fd);
      return 0;
    },
    sock_poll(fd, _timeoutMs) {
      const c = conns.get(fd);
      if (!c) return 4;
      if (!c.eof && c.pos < c.rx.length) return 1;
      return 4; // HUP after banner so telnet exits
    },
    sock_resolve(hostPtr, hostLen, outPtr, outSize) {
      log.resolve++;
      readStr(hostPtr, hostLen);
      const ip = enc.encode("10.0.2.2");
      const n = Math.min(ip.length, outSize);
      mem().set(ip.subarray(0, n), outPtr);
      return n;
    },
  };

  const m = new WebAssembly.Module(readFileSync(BB));
  const inst = new WebAssembly.Instance(m, { ...wasi.getImportObject(), yore });
  const exportedMemory = inst.exports.memory;
  if (!(exportedMemory instanceof WebAssembly.Memory))
    throw new Error("WASI mock module has no memory export");
  memory = exportedMemory;
  let code = 0;
  try {
    code = wasi.start(inst);
  } catch (e) {
    code =
      e !== null && typeof e === "object" && "code" in e && typeof e.code === "number" ? e.code : 1;
  }
  return { code, log };
}

console.log("Running committed busybox.wasm telnet against a mock yore.sock_* network…");

const named = runTelnet(["gateway.local"]);
check("named host resolves via yore.sock_resolve", named.log.resolve >= 1);
check(
  "connects via yore.sock_connect",
  named.log.connect >= 1,
  `hosts=${JSON.stringify(named.log.hosts)}`,
);
check("reads the banner via yore.sock_recv", named.log.recv >= 1);
check(
  "socket fd is in the busybox SOCK_FD_BASE range (≥700)",
  (named.log.hosts.at(0)?.fd ?? -1) >= 700,
);

const ip = runTelnet(["10.0.2.2", "23"]);
check("IP-literal skips resolve", ip.log.resolve === 0);
check("IP-literal connects to port 23", ip.log.connect === 1 && ip.log.hosts.at(0)?.port === 23);
check("IP-literal reads the banner", ip.log.recv >= 1);

console.log(failures ? `\n${String(failures)} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
