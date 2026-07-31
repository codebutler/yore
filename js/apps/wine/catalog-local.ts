// pc-local Wine demos that aren't on the upstream wine-assembly site.
// Merged into the catalog at runtime (see index.ts). Keep this hand-edited —
// `scripts/build-wine-catalog.mjs` only regenerates catalog.ts from upstream.

import type { WineDemo } from "./catalog.ts";

/** Same shape as WineDemo, plus a same-origin base for install fetches. */
export type LocalWineDemo = WineDemo & {
  /** Absolute base URL (trailing slash). `installDemo` fetches files from here
   *  instead of the wine-assembly CORP proxy. */
  localBase: string;
};

export const WINE_LOCAL_DEMOS: LocalWineDemo[] = [
  {
    id: "putty",
    label: "PuTTY",
    group: "Internet",
    // 0.60 — last classic PE32 build that fits our Win32 surface well
    // (newer CRTs probe IsProcessorFeaturePresent; 0.70+ also need more UI).
    exe: "putty.exe",
    localBase: new URL("../../../vendor/wine-demos/putty/", import.meta.url).href,
  },
  {
    id: "mirc",
    label: "mIRC",
    group: "Internet",
    // 4.1 — last zip-distributed PE32 (MIRC32.EXE) before installers switched
    // to a custom encrypted ARNI payload we can't unpack offline. Seeds
    // irc.buzz.internal:6667 in mirc.ini for the Buzz IRC proxy.
    exe: "mirc.exe",
    files: ["mirc.ini", "aliases.ini", "popups.ini", "remote.ini", "mirc.hlp"],
    localBase: new URL("../../../vendor/wine-demos/mirc/", import.meta.url).href,
  },
];

export const WINE_LOCAL_DEMO_GROUPS: string[] = [...new Set(WINE_LOCAL_DEMOS.map((d) => d.group))];
