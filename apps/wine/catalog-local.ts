// Yore-local Wine demos that aren't on the upstream wine-assembly site.
// Merged into the catalog at runtime (see index.ts). Keep this hand-edited —
// `scripts/build-wine-catalog.mjs` only regenerates catalog.ts from upstream.

import type { WineDemo } from "./catalog.ts";

/** Same shape as WineDemo, plus a same-origin base for install fetches. */
export type LocalWineDemo = WineDemo & {
  /** Absolute base URL (trailing slash). `installDemo` fetches files from here
   *  instead of the wine-assembly CORP proxy. */
  localBase: string;
};

/** Comic Chat's art tree, relative to the exe folder on both sides. */
const COMIC_ART = [
  "ComicArt/Backdrop/field.bmp",
  "ComicArt/Backdrop/pastoral.bmp",
  "ComicArt/Backdrop/room8bs.bmp",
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
];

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
    id: "comic-chat",
    label: "Comic Chat",
    group: "Internet",
    // Microsoft Comic Chat 1.0-pre (rup 206) — the 1996 IRC client that renders
    // conversations as comic strips. MFC 4.0 OLE doc/view app; boots on the
    // in-emulator OLE structured storage (IStorage/IStream). Connects to the
    // Buzz IRC proxy at irc.buzz.internal:6667, same as mIRC.
    exe: "chat.exe",
    files: [
      "lhwrap.dll",
      "profile.txt",
      "titles.txt",
      // Subdirectories must be pinned with the object form — a bare string
      // entry installs flat at C:\<basename> (see WineDemo.files), and Comic
      // Chat reads its art from <exe dir>\ComicArt\Avatars|Backdrop.
      ...COMIC_ART.map((p) => ({ url: p, vfsPath: p })),
    ],
    localBase: new URL("../../../vendor/wine-demos/comic-chat/", import.meta.url).href,
  },
  {
    id: "mirc",
    label: "mIRC",
    group: "Internet",
    // 6.35 — last build that still supports Win95/98/ME/NT4. Official
    // distribution is NSIS (extractable offline with 7-Zip); newer 7.x
    // needs XP+. Seeds irc.buzz.internal:6667 for the Buzz IRC proxy.
    exe: "mirc.exe",
    files: [
      "mirc.ini",
      "servers.ini",
      "urls.ini",
      "mirc.chm",
      { url: "scripts/aliases.ini", vfsPath: "scripts/aliases.ini" },
      { url: "scripts/popups.ini", vfsPath: "scripts/popups.ini" },
    ],
    localBase: new URL("../../../vendor/wine-demos/mirc/", import.meta.url).href,
  },
];

export const WINE_LOCAL_DEMO_GROUPS: string[] = [...new Set(WINE_LOCAL_DEMOS.map((d) => d.group))];
