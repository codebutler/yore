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

/** Nested guest paths for Comic Chat's ComicArt tree + companion text files. */
const COMIC_CHAT_FILES: Array<{ url: string; vfsPath: string }> = [
  "ComicArt/Avatars/anna.avb",
  "ComicArt/Avatars/armando.avb",
  "ComicArt/Avatars/bolo.avb",
  "ComicArt/Avatars/connor.avb",
  "ComicArt/Avatars/cro.avb",
  "ComicArt/Avatars/dan.avb",
  "ComicArt/Avatars/denise.avb",
  "ComicArt/Avatars/fc_ang_l.bmp",
  "ComicArt/Avatars/fc_ang_s.bmp",
  "ComicArt/Avatars/fc_bor_l.bmp",
  "ComicArt/Avatars/fc_bor_s.bmp",
  "ComicArt/Avatars/fc_coy_l.bmp",
  "ComicArt/Avatars/fc_coy_s.bmp",
  "ComicArt/Avatars/fc_ded_l.bmp",
  "ComicArt/Avatars/fc_hap_l.bmp",
  "ComicArt/Avatars/fc_hap_s.bmp",
  "ComicArt/Avatars/fc_hp2_s.bmp",
  "ComicArt/Avatars/fc_laf_l.bmp",
  "ComicArt/Avatars/fc_laf_s.bmp",
  "ComicArt/Avatars/fc_neu_l.bmp",
  "ComicArt/Avatars/fc_neu_s.bmp",
  "ComicArt/Avatars/fc_sad_l.bmp",
  "ComicArt/Avatars/fc_sad_s.bmp",
  "ComicArt/Avatars/fc_sca_l.bmp",
  "ComicArt/Avatars/fc_sca_s.bmp",
  "ComicArt/Avatars/fc_sho_l.bmp",
  "ComicArt/Avatars/fc_sho_s.bmp",
  "ComicArt/Avatars/frog1a.bmp",
  "ComicArt/Avatars/glenda.avb",
  "ComicArt/Avatars/hugh.avb",
  "ComicArt/Avatars/jordan.avb",
  "ComicArt/Avatars/lance.avb",
  "ComicArt/Avatars/lynnea.avb",
  "ComicArt/Avatars/margaret.avb",
  "ComicArt/Avatars/mike.avb",
  "ComicArt/Avatars/pedagog.avb",
  "ComicArt/Avatars/rainbow.avb",
  "ComicArt/Avatars/susan.avb",
  "ComicArt/Avatars/tiki.avb",
  "ComicArt/Avatars/tongtyed.avb",
  "ComicArt/Avatars/tux.avb",
  "ComicArt/Avatars/waf.avb",
  "ComicArt/Avatars/xeno.avb",
  "ComicArt/Backdrop/field.bmp",
  "ComicArt/Backdrop/pastoral.bmp",
  "ComicArt/Backdrop/room8bs.bmp",
  "profile.txt",
  "titles.txt",
  "lobby.ccr",
].map((rel) => ({ url: rel, vfsPath: `c:\\${rel.replace(/\//g, "\\")}` }));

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
    id: "comicchat",
    label: "Comic Chat",
    group: "Internet",
    // Classic v1.0-pre PE32 from microsoft/comic-chat (MIT). The unofficial
    // VS2022 modern builds need GDI+/uxtheme/FlsAlloc — too new for us.
    exe: "chat.exe",
    dlls: ["lhwrap.dll"],
    files: COMIC_CHAT_FILES,
    requiredFiles: true,
    localBase: new URL("../../../vendor/wine-demos/comic-chat/", import.meta.url).href,
  },
];

export const WINE_LOCAL_DEMO_GROUPS: string[] = [...new Set(WINE_LOCAL_DEMOS.map((d) => d.group))];
