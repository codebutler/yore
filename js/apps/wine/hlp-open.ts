// hlp-open.ts — turn a VFS .hlp entry into a WineBootInput that launches the
// bundled hlpview.exe stub (js/apps/wine/bin/hlpview.exe). DOM-free leaf
// (bun-tested): the stub calls WinHelpA; wine-assembly's in-process help
// viewer paints the topics.

import type { WineBootInput } from "./wine-common.ts";

const HLPVIEW_URL = new URL("./bin/hlpview.exe", import.meta.url).href;

let stubCache: Uint8Array | null = null;

/** Load (and session-cache) the hlpview.exe PE bytes. */
export async function loadHlpViewExe(
  fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
  if (stubCache) return stubCache;
  const resp = await fetchImpl(HLPVIEW_URL);
  if (!resp.ok) throw new Error(`hlpview.exe missing (${resp.status})`);
  stubCache = new Uint8Array(await resp.arrayBuffer());
  return stubCache;
}

/** Pure: build the boot input for a help file (stub PE + .hlp sibling + args). */
export function hlpBootInput(
  hlpName: string,
  hlpBytes: Uint8Array,
  stubBytes: Uint8Array,
): WineBootInput {
  const base = hlpName.replace(/^.*[\\/]/, "") || "help.hlp";
  return {
    name: "hlpview.exe",
    bytes: stubBytes,
    siblings: [{ relPath: base, bytes: hlpBytes }],
    // WinMain lpCmdLine — bare basename is enough (sibling lands at C:\).
    args: base,
  };
}

/** Test seam — drop the session cache between tests. */
export function _resetHlpViewCacheForTests(): void {
  stubCache = null;
}
