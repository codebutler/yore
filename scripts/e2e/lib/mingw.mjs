// Build a Win32 guest exe for the Berrrywine e2e scripts.
//
// The guest runs on a Windows 98-era C runtime, msvcrt.dll. mingw-w64 14
// toolchains (Homebrew's, and any built --with-default-msvcrt=ucrt) default to
// the Universal CRT instead: their headers turn stdio into imports such as
// __acrt_iob_func from api-ms-win-crt-*.dll, which no Win98 program imports
// and the engine does not implement, so the guest traps before main runs.
// -mcrtdll=msvcrt-os selects the real msvcrt.dll for both the headers and the
// import library. GCC older than 13 has no -mcrtdll and already defaults to
// msvcrt, so a compiler that refuses the flag builds again without it.

import { spawnSync } from "node:child_process";

const CC = "i686-w64-mingw32-gcc";

/**
 * Compiles `src` to `out` with the extra `args`.
 * @param {string} src
 * @param {string} out
 * @param {readonly string[]} args
 * @returns {{ ok: true } | { ok: false, error: string }}
 */
export function buildGuestExe(src, out, args) {
  const run = (/** @type {readonly string[]} */ crt) =>
    spawnSync(CC, ["-O2", "-mwindows", ...crt, src, "-o", out, ...args], { encoding: "utf8" });
  let cc = run(["-mcrtdll=msvcrt-os"]);
  if (cc.status !== 0 && /mcrtdll/.test(cc.stderr)) cc = run([]);
  if (cc.status === 0) return { ok: true };
  return { ok: false, error: cc.stderr || String(cc.error ?? `exit ${String(cc.status)}`) };
}
