// Yore-local Wine demos that aren't on the upstream berrry-wine site.
// Merged into the catalog at runtime (see index.ts). Keep this hand-edited —
// `scripts/build-wine-catalog.mjs` only regenerates catalog.ts from upstream.

import type { WineDemo, WineDemoFile } from "./catalog.ts";

/** Same shape as WineDemo, plus a same-origin base for install fetches. */
export type LocalWineDemo = WineDemo & {
  /** Absolute base URL (trailing slash). `installDemo` fetches files from here
   *  instead of the berrry-wine CORP proxy. */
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

const AIM_FILES = [
  "AIM95.HLP",
  "Admin.ocm",
  "AimRes.dll",
  "AlertUI.ocm",
  "ChatUI.ocm",
  "NTP.ocm",
  "OscMail.ocm",
  "OscSrch.ocm",
  "PopupShim.dll",
  "SendFile.exe",
  "ShareFile.exe",
  "Sounds/cashregister.wav",
  "Sounds/dooropen.wav",
  "Sounds/doorslam.wav",
  "Sounds/imrcv.wav",
  "Sounds/imsend.wav",
  "Sounds/moo.wav",
  "Sounds/newalert.wav",
  "Sounds/newmail.wav",
  "Sounds/phone.wav",
  "Sounds/ring.wav",
  "Sounds/talkbeg.wav",
  "Sounds/talkend.wav",
  "Sounds/talkstop.wav",
  "StatsShim.dll",
  "TranslateShim.dll",
  "advert.ocm",
  "aim.odl",
  "aim95.CNT",
  "aimalert.gif",
  "aimauto.exe",
  "aimtalk.dll",
  "ate32.dll",
  "ateima32.dll",
  "atla.dll",
  "atlu.dll",
  "browse.ocm",
  "buddyui.ocm",
  "chksign.dll",
  "coolbos.dll",
  "coolbucky.dll",
  "coolhttp.dll",
  "coolsocket.dll",
  "coolsos.dll",
  "csh.dll",
  "icbmft.ocm",
  "icbmftvc.lst",
  "icbmui.ocm",
  "idlemon.dll",
  "imagehlp.dll",
  "inetsocket.dll",
  "jga0aol.dll",
  "jga1aol.dll",
  "jgataol.dll",
  "jgedaol.dll",
  "jgs2aol.dll",
  "jgs3aol.dll",
  "jgseaol.dll",
  "jgtkaol.dll",
  "licens32.txt",
  "locateui.ocm",
  "miscui.ocm",
  "msvcrt.dll",
  "netwait.odl",
  "oscarui.dll",
  "osclogin.ocm",
  "oscmain.ocm",
  "osconfig.ocm",
  "oscore.dll",
  "oscres.dll",
  "popup.ocm",
  "proto.ocm",
  "rvapps.ocm",
  "rvappstm.lst",
  "startup.ocm",
  "stats.ocm",
  "stockalert.gif",
  "ticker.ocm",
  "uninstll.exe",
  "unwise32.exe",
  "unwise32.ini",
  "upgrade.exe",
  "wndutils.dll",
  "xmlparse.dll",
  "xpcs.dll",
  "xprt.dll",
  "xptl.dll",
];

const HOVER_FILES = [
  "HOVER.CNT",
  "HOVER.HLP",
  "HOVRREAD.TXT",
  "WAVEMIX.INF",
  "MAZES/MAZE1.MAZ",
  "MAZES/MAZE2.MAZ",
  "MAZES/MAZE3.MAZ",
  "MAZES/SMALL.MAZ",
  "MAZES/SMALL.TEX",
  "MAZES/TEXT1.TEX",
  "MAZES/TEXT2.TEX",
  "MAZES/TEXT3.TEX",
  "SOUNDS/MIXED/ATTKPING.WAV",
  "SOUNDS/MIXED/CLOAK_EN.WAV",
  "SOUNDS/MIXED/CLOAK_ST.WAV",
  "SOUNDS/MIXED/ENG_HIGH.WAV",
  "SOUNDS/MIXED/ENG_IDLE.WAV",
  "SOUNDS/MIXED/ENG_LOW.WAV",
  "SOUNDS/MIXED/ENG_NORM.WAV",
  "SOUNDS/MIXED/FLAGR_DR.WAV",
  "SOUNDS/MIXED/FLAGR_ST.WAV",
  "SOUNDS/MIXED/GAMEOVR.WAV",
  "SOUNDS/MIXED/HIT_MAPE.WAV",
  "SOUNDS/MIXED/HIT_POD.WAV",
  "SOUNDS/MIXED/HIT_ROBT.WAV",
  "SOUNDS/MIXED/HIT_SHLD.WAV",
  "SOUNDS/MIXED/HIT_WALL.WAV",
  "SOUNDS/MIXED/HOLD_EN.WAV",
  "SOUNDS/MIXED/HOLD_ST.WAV",
  "SOUNDS/MIXED/INVIN_EN.WAV",
  "SOUNDS/MIXED/INVIN_ST.WAV",
  "SOUNDS/MIXED/JUMP_EN.WAV",
  "SOUNDS/MIXED/JUMP_ST.WAV",
  "SOUNDS/MIXED/LEVLSTRT.WAV",
  "SOUNDS/MIXED/OBT_CLOA.WAV",
  "SOUNDS/MIXED/OBT_HFLG.WAV",
  "SOUNDS/MIXED/OBT_JUMP.WAV",
  "SOUNDS/MIXED/OBT_RFLG.WAV",
  "SOUNDS/MIXED/OBT_WALL.WAV",
  "SOUNDS/MIXED/SHIELD.WAV",
  "SOUNDS/MIXED/SKID_ST.WAV",
  "SOUNDS/MIXED/SPEED_EN.WAV",
  "SOUNDS/MIXED/SPEED_RE.WAV",
  "SOUNDS/MIXED/WINLEVEL.WAV",
  "SOUNDS/MUSIC/MUSIC1.MUZ",
  "SOUNDS/MUSIC/MUSIC2.MUZ",
  "SOUNDS/MUSIC/MUSIC3.MUZ",
  "SOUNDS/UNMIXED/ATTKPING.WAV",
  "SOUNDS/UNMIXED/CLOAK_EN.WAV",
  "SOUNDS/UNMIXED/CLOAK_ST.WAV",
  "SOUNDS/UNMIXED/ENG_HIGH.WAV",
  "SOUNDS/UNMIXED/ENG_IDLE.WAV",
  "SOUNDS/UNMIXED/ENG_LOW.WAV",
  "SOUNDS/UNMIXED/ENG_NORM.WAV",
  "SOUNDS/UNMIXED/FLAGR_DR.WAV",
  "SOUNDS/UNMIXED/FLAGR_ST.WAV",
  "SOUNDS/UNMIXED/GAMEOVR.WAV",
  "SOUNDS/UNMIXED/HIT_MAPE.WAV",
  "SOUNDS/UNMIXED/HIT_POD.WAV",
  "SOUNDS/UNMIXED/HIT_ROBT.WAV",
  "SOUNDS/UNMIXED/HIT_SHLD.WAV",
  "SOUNDS/UNMIXED/HIT_WALL.WAV",
  "SOUNDS/UNMIXED/HOLD_EN.WAV",
  "SOUNDS/UNMIXED/HOLD_ST.WAV",
  "SOUNDS/UNMIXED/INVIN_EN.WAV",
  "SOUNDS/UNMIXED/INVIN_ST.WAV",
  "SOUNDS/UNMIXED/JUMP_EN.WAV",
  "SOUNDS/UNMIXED/JUMP_ST.WAV",
  "SOUNDS/UNMIXED/LEVLSTRT.WAV",
  "SOUNDS/UNMIXED/OBT_CLOA.WAV",
  "SOUNDS/UNMIXED/OBT_HFLG.WAV",
  "SOUNDS/UNMIXED/OBT_JUMP.WAV",
  "SOUNDS/UNMIXED/OBT_RFLG.WAV",
  "SOUNDS/UNMIXED/OBT_WALL.WAV",
  "SOUNDS/UNMIXED/SHIELD.WAV",
  "SOUNDS/UNMIXED/SKID_ST.WAV",
  "SOUNDS/UNMIXED/SPEED_EN.WAV",
  "SOUNDS/UNMIXED/SPEED_RE.WAV",
  "SOUNDS/UNMIXED/WINLEVEL.WAV",
  "SOUNDS/WAVEMIX.INF",
  "SOUNDS/WMCONFIG.EXE",
];

export const WINE_LOCAL_DEMOS: LocalWineDemo[] = [
  {
    id: "aim",
    label: "AOL Instant Messenger",
    group: "Internet",
    // 4.8.2616 uses the classic OSCAR login host and reaches the Buzz proxy
    // through the gateway hostname mapping.
    exe: "aim.exe",
    files: AIM_FILES.map((path) => ({ url: path, vfsPath: path })),
    requiredFiles: true,
    localBase: new URL("../../vendor/wine-demos/aim/", import.meta.url).href,
  },
  {
    id: "putty",
    label: "PuTTY",
    group: "Internet",
    // 0.60 — last classic PE32 build that fits our Win32 surface well
    // (newer CRTs probe IsProcessorFeaturePresent; 0.70+ also need more UI).
    exe: "putty.exe",
    localBase: new URL("../../vendor/wine-demos/putty/", import.meta.url).href,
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
    localBase: new URL("../../vendor/wine-demos/comic-chat/", import.meta.url).href,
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
    localBase: new URL("../../vendor/wine-demos/mirc/", import.meta.url).href,
  },
  {
    id: "miranda",
    label: "Miranda IM",
    group: "Internet",
    // Original Miranda IM 0.7.12 ANSI with its matching AIM and IRC plugins.
    // The profile seeds both protocols against the Buzz guest gateways.
    exe: "miranda32.exe",
    // IRC.dll is loaded at runtime, so the exe import scan cannot see its VC6 dependency.
    dlls: ["../../wine-runtime/msvcp60.dll"],
    files: [
      "mirandaboot.ini",
      "yore.dat",
      "autoexec_buzz.ini",
      "zlib.dll",
      "winssl.dll",
      { url: "Plugins/Aim.dll", vfsPath: "Plugins/Aim.dll" },
      { url: "Plugins/IRC.dll", vfsPath: "Plugins/IRC.dll" },
      { url: "Plugins/chat.dll", vfsPath: "Plugins/chat.dll" },
      { url: "Plugins/clist_classic.dll", vfsPath: "Plugins/clist_classic.dll" },
      { url: "Plugins/dbx_3x.dll", vfsPath: "Plugins/dbx_3x.dll" },
      { url: "Plugins/srmm.dll", vfsPath: "Plugins/srmm.dll" },
      { url: "Plugins/IRC_servers.ini", vfsPath: "Plugins/IRC_servers.ini" },
      { url: "Icons/proto_AIM.dll", vfsPath: "Icons/proto_AIM.dll" },
      { url: "Icons/proto_IRC.dll", vfsPath: "Icons/proto_IRC.dll" },
    ],
    requiredFiles: true,
    localBase: new URL("../../vendor/wine-demos/miranda/", import.meta.url).href,
  },
  {
    id: "hover",
    label: "Hover!",
    group: "Games",
    // Microsoft Hover! from the Windows 95 CD-ROM (\FUNSTUFF\HOVER): 3D
    // hovercraft capture-the-flag game with mazes, textures, music and WAVs.
    exe: "HOVER.EXE",
    // DASHRES.DLL (dashboard resources) and HOVERHLP.DLL are loaded at runtime
    // by Hover!'s worker thread; declare them so they are mapped before T1 runs.
    dlls: ["DASHRES.DLL", "HOVERHLP.DLL"],
    files: HOVER_FILES.map((path) => ({ url: path, vfsPath: path })),
    requiredFiles: true,
    desktopColorDepth: 8,
    localBase: new URL("../../vendor/wine-demos/hover/", import.meta.url).href,
  },
  {
    id: "scr_3dmaze",
    label: "3D Maze",
    group: "Screen Savers",
    // Microsoft OpenGL 3D Maze Screen Saver from Windows 95 OSR2 / Windows 98.
    exe: "ssmaze.scr",
    args: "/s",
    localBase: new URL("../../vendor/wine-demos/3d-maze/", import.meta.url).href,
  },
];

/** Files the desktop adds to an upstream program's install, served beside the
 *  app. Each `url` is absolute, so the installer fetches it here while the
 *  rest of the program still comes from the asset host. */
export const WINE_LOCAL_EXTRA_FILES: Partial<Record<string, WineDemoFile[]>> = {
  // Winamp 2.91's MIDI input plug-in ("Nullsoft MIDI player 3.01"), from the
  // same release's full installer; the asset host ships only in_mp3. Provenance:
  // vendor/wine-demos/README.md.
  winamp: [
    {
      url: new URL("../../vendor/wine-demos/winamp/in_midi.dll", import.meta.url).href,
      vfsPath: "c:\\plugins\\in_midi.dll",
    },
  ],
};

/** `demo` with the desktop's extra files appended, when it has any. */
export function withLocalExtraFiles(demo: WineDemo): WineDemo {
  const extra = WINE_LOCAL_EXTRA_FILES[demo.id];
  return extra ? { ...demo, files: [...(demo.files ?? []), ...extra] } : demo;
}

export const WINE_LOCAL_DEMO_GROUPS: string[] = [...new Set(WINE_LOCAL_DEMOS.map((d) => d.group))];
