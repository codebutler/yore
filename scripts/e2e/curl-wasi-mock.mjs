#!/usr/bin/env node
// curl-wasi-mock.mjs — run the committed vendor/curl-wasi/curl.wasm under Node's
// WASI against a MOCK network that implements the yore.sock_* imports the C shim
// (vendor/curl-wasi/wasi-compat/yore_net.c) calls. Proves the whole
// getaddrinfo → connect → send → poll → recv → close path + curl's HTTP parsing
// end-to-end, WITHOUT a live Wisp relay — so it runs in CI. A live relay is
// exercised by hand via scripts/e2e/wisp-uplink.mjs (the Wisp client itself);
// the sandbox can't reach a real gateway.
//
//   node scripts/e2e/curl-wasi-mock.mjs
//
// Exits non-zero on any failed check.

import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";
import { fileURLToPath } from "node:url";

const CURL = fileURLToPath(new URL("../../vendor/curl-wasi/curl.wasm", import.meta.url));
const dec = new TextDecoder();
const enc = new TextEncoder();

let failures = 0;
/** @param {string} name @param {boolean} ok @param {string} [detail] */
const check = (name, ok, detail) => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const BODY = "hello from the mock relay\n";
const RESPONSE = enc.encode(
  `HTTP/1.0 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${String(BODY.length)}\r\n` +
    `Connection: close\r\n\r\n${BODY}`,
);

/** Run curl.wasm with the given args against the mock network; returns
 *  { code, stdout, log } where log records the bridge calls made. */
/** @param {string[]} args */
function runCurl(args) {
  const wasi = new WASI({
    version: "preview1",
    args: ["curl", ...args],
    env: {},
    returnOnExit: true,
  });
  /** @type {Map<number,{rx:Uint8Array|null,pos:number,sentReq:boolean}>} */
  const conns = new Map(); // fd -> { rx, pos, sentReq }
  const log = { resolve: 0, connect: 0, send: 0, recv: 0, close: 0 };
  /** @type {WebAssembly.Memory|undefined} */
  let memory;
  const mem = () => {
    if (!memory) throw new Error("WASI mock memory was not initialized");
    return new Uint8Array(memory.buffer);
  };
  /** @param {number} ptr @param {number} len */
  const readStr = (ptr, len) => dec.decode(mem().slice(ptr, ptr + len));

  /** @type {Record<string,(...args:number[])=>number>} */
  const cb = {
    sock_connect(fd, hostPtr, hostLen, port) {
      log.connect++;
      readStr(hostPtr, hostLen); // exercise the marshalling
      void port;
      conns.set(fd, { rx: null, pos: 0, sentReq: false });
      return 0;
    },
    sock_send(fd, bufPtr, len) {
      const c = conns.get(fd);
      if (!c) return -4;
      log.send++;
      readStr(bufPtr, len);
      c.rx = RESPONSE;
      c.pos = 0;
      c.sentReq = true;
      return len;
    },
    sock_recv(fd, bufPtr, maxlen, nonblock) {
      const c = conns.get(fd);
      if (!c) return -6;
      if (!c.rx || c.pos >= c.rx.length) return c.sentReq ? 0 : nonblock ? -1 : 0;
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
      return conns.has(fd) ? 1 : 4;
    },
    sock_resolve(hostPtr, hostLen, outPtr, outSize) {
      log.resolve++;
      readStr(hostPtr, hostLen);
      const ip = enc.encode("192.0.2.1"); // TEST-NET-1
      const n = Math.min(ip.length, outSize);
      mem().set(ip.subarray(0, n), outPtr);
      return n;
    },
  };

  /** @type {Uint8Array[]} */
  const chunks = [];
  // Capture stdout by wrapping fd_write on the WASI import object is fiddly;
  // instead we let WASI write to the inherited stdout. For assertions we rely on
  // the exit code + bridge-call log; the body correctness is checked by a
  // separate curl exit (curl fails non-zero on a short/garbled response).
  const m = new WebAssembly.Module(readFileSync(CURL));
  // The committed module imports these six socket functions from `yore`.
  const inst = new WebAssembly.Instance(m, { ...wasi.getImportObject(), yore: cb });
  const exportedMemory = inst.exports.memory;
  if (!(exportedMemory instanceof WebAssembly.Memory))
    throw new Error("WASI mock module has no memory export");
  memory = exportedMemory;
  const code = wasi.start(inst);
  return { code, log, chunks };
}

console.log("Running committed curl.wasm against a mock yore.sock_* network…");

// A plain HTTP GET must complete cleanly through the whole bridge path.
const http = runCurl(["-s", "http://example.test/"]);
check("HTTP GET exits 0", http.code === 0, `exit ${String(http.code)}`);
check("resolved the host via yore.sock_resolve", http.log.resolve >= 1);
check("opened a stream via yore.sock_connect", http.log.connect >= 1);
check("sent the request via yore.sock_send", http.log.send >= 1);
check("read the response via yore.sock_recv", http.log.recv >= 1);
check("closed the socket via yore.sock_close", http.log.close >= 1);

// A literal dotted-quad host skips DNS (getaddrinfo short-circuits in yore_net.c).
const ip = runCurl(["-s", "http://192.0.2.1/"]);
check("IP-literal GET exits 0", ip.code === 0, `exit ${String(ip.code)}`);
check("IP literal skips yore.sock_resolve", ip.log.resolve === 0);

console.log(failures ? `\n${String(failures)} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
