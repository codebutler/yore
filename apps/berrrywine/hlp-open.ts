// hlp-open.ts — turn a VFS .hlp entry into a WineBootInput that launches the
// vendored Microsoft winhlp32.exe (vendor/wine-demos/winhlp32/). DOM-free leaf
// (bun-tested): the .hlp lands as a C:\ sibling; cmdline is the basename
// (same contract as Win98's hlpfile\shell\open\command).

import type { WineBootInput } from "./wine-common.ts";

const WINHLP32_BASE = new URL("../../vendor/wine-demos/winhlp32/", import.meta.url).href;

/** Companion files that live next to winhlp32.exe on a real Win98 install. */
const WINHLP32_COMPANIONS = ["whlp32t.dll", "ftsrch.dll", "winhlp32.hlp", "winhlp32.cnt"] as const;

let viewerCache: {
  exe: Uint8Array;
  companions: Array<{ relPath: string; bytes: Uint8Array }>;
} | null = null;

/** Load (and session-cache) winhlp32.exe + its companion DLLs/help. */
export async function loadWinHlp32(fetchImpl: typeof fetch = fetch): Promise<{
  exe: Uint8Array;
  companions: Array<{ relPath: string; bytes: Uint8Array }>;
}> {
  if (viewerCache) return viewerCache;
  const exeResp = await fetchImpl(WINHLP32_BASE + "winhlp32.exe");
  if (!exeResp.ok) throw new Error(`winhlp32.exe missing (${String(exeResp.status)})`);
  const exe = new Uint8Array(await exeResp.arrayBuffer());
  const companions: Array<{ relPath: string; bytes: Uint8Array }> = [];
  for (const name of WINHLP32_COMPANIONS) {
    const resp = await fetchImpl(WINHLP32_BASE + name);
    if (!resp.ok) continue; // optional — basic topic view doesn't need FTS
    companions.push({ relPath: name, bytes: new Uint8Array(await resp.arrayBuffer()) });
  }
  viewerCache = { exe, companions };
  return viewerCache;
}

/** Pure: build the boot input for a help file (winhlp32 + companions + .hlp). */
export function hlpBootInput(
  hlpName: string,
  hlpBytes: Uint8Array,
  viewerBytes: Uint8Array,
  companions: Array<{ relPath: string; bytes: Uint8Array }> = [],
): WineBootInput {
  const base = hlpName.replace(/^.*[\\/]/, "") || "help.hlp";
  return {
    name: "winhlp32.exe",
    bytes: viewerBytes,
    siblings: [...companions, { relPath: base, bytes: hlpBytes }],
    // WinMain lpCmdLine — bare basename (sibling lands at C:\).
    args: base,
    access: "own",
  };
}

/** Test seam — drop the session cache between tests. */
export function _resetWinHlp32CacheForTests(): void {
  viewerCache = null;
}
