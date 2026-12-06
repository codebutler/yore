// Regenerate apps/berrrywine/catalog.ts from berrry-wine's own app registry.
//
// The registry is the engine's `lib/apps.js` (what every program is made of:
// its exe, DLLs, data files and launch settings). It is read from a checkout
// of the codebutler/berrry-wine fork at the commit vendor/berrry-wine/fetch.sh
// pins, so the catalog and the engine describe the same programs:
//
//   bun scripts/build-wine-catalog.mjs --fork=/path/to/berrry-wine
//
// The catalog lists every program the berrry.wine desktop offers
// (DESKTOP_APPS), each of the Plus! 98 screen savers its Screen Savers applet
// launches, and every program the catalog listed before (CARRIED_IDS). Big
// demos keep their file lists in a manifest beside their data on the asset
// host (`localFileManifest`); those are fetched here and folded into the
// entry, so the app never needs a second request to learn what to download.
//
// Only launch data that describes a program's installation is carried:
// files (with their guest paths), registry and INI values an installer would
// have written, environment variables, the Win16 modules an NE program
// links, and the display depth or code page it runs under. Upstream's
// per-app input hooks, scripted dialog dismissals, byte patches and LAN
// scripts are not: they detect or drive one program, which this desktop's
// Wine rule forbids (.claude/rules/wine.md).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The asset host the registry's relative paths resolve against. */
const ASSET_HOST = "https://berrry.wine/";
const OUT = new URL("../apps/berrrywine/catalog.ts", import.meta.url);

const forkArg = process.argv.find((a) => a.startsWith("--fork="));
const FORK = forkArg ? forkArg.slice("--fork=".length) : process.env.BERRRY_WINE_SRC;
if (!FORK) throw new Error("usage: build-wine-catalog.mjs --fork=<berrry-wine checkout>");

const require = createRequire(import.meta.url);
const registry = z
  .object({
    APPS: z.record(z.string(), z.record(z.string(), z.unknown())),
    DESKTOP_APPS: z.array(z.tuple([z.string(), z.string(), z.string()])),
  })
  .parse(require(path.resolve(FORK, "lib/apps.js")));

// Programs this catalog listed before upstream's desktop set changed, with
// the labels and groups they already had. Never dropped.
/** @type {Array<[id: string, label: string, group: string]>} */
const CARRIED_IDS = [
  ["notepad98", "Notepad (98)", "Win98 Accessories"],
  ["write", "Write", "Win98 Accessories"],
  ["mplayer", "Media Player", "Win98 Accessories"],
  ["mplay32", "Media Player 32", "Win98 Accessories"],
  ["cdplayer", "CD Player", "Win98 Accessories"],
  ["sndvol32", "Volume Control", "Win98 Accessories"],
  ["vol98", "Volume (98)", "Win98 Accessories"],
  ["fontview", "Font Viewer", "Win98 Accessories"],
  ["kodakprv", "Kodak Preview", "Win98 Accessories"],
  ["hypertrm", "HyperTerminal", "Win98 Accessories"],
  ["telnet", "Telnet", "Win98 Accessories"],
  ["winipcfg", "IP Config", "Win98 Accessories"],
  ["explorer98", "Explorer (98)", "Win98 Accessories"],
  ["welcome98", "Welcome (98)", "Win98 Accessories"],
  ["tour98", "Win98 Tour", "Win98 Accessories"],
  ["sysmon", "System Monitor", "Win98 Accessories"],
  ["rsrcmtr", "Resource Meter", "Win98 Accessories"],
  ["cleanmgr", "Disk Cleanup", "Win98 Accessories"],
  ["claass", "Calculator (XP)", "XP"],
  ["xp_eos", "XP End of Life", "XP"],
  ["mspaint_ep", "MSPaint (EP)", "Other"],
  ["mspaint", "Paint (NT/MFC)", "Other"],
  ["winmine", "Minesweeper (XP)", "Other"],
  ["sndrec32_xp", "Sound Recorder (XP)", "Other"],
  ["pinball_plus95", "Space Cadet Pinball (Plus! 95)", "Other"],
  ["dx_ddex1", "DDraw Sample 1 (ddex1)", "DirectX SDK Samples"],
  ["dx_ddex2", "DDraw Sample 2 (ddex2)", "DirectX SDK Samples"],
  ["dx_flip2d", "Flip2D", "DirectX SDK Samples"],
  ["dx_palette", "Palette", "DirectX SDK Samples"],
  ["dx_stretch", "Stretch", "DirectX SDK Samples"],
  ["dx_donut", "Donut", "DirectX SDK Samples"],
  ["dx_foxbear", "FoxBear (sprite demo)", "DirectX SDK Samples"],
  ["dx_tunnel", "D3DIM Tunnel", "DirectX SDK Samples"],
  ["dx_twist", "D3DIM Twist", "DirectX SDK Samples"],
  ["dx_boids", "D3DIM Boids", "DirectX SDK Samples"],
  ["dx_globe", "D3DIM Globe", "DirectX SDK Samples"],
  ["dx_bellhop", "D3DIM Bellhop", "DirectX SDK Samples"],
  ["dx_viewer", "D3DIM Viewer", "DirectX SDK Samples"],
  ["dx_flip3dtl", "D3DIM Flip3DTL", "DirectX SDK Samples"],
  ["dx_wormhole", "D3DIM Wormhole", "DirectX SDK Samples"],
];

// Groups for upstream's desktop programs (the registry has labels, not
// groups). The labels below override upstream's where the catalog already
// named a program.
/** @type {Record<string, { group: string, label?: string }>} */
const DESKTOP_GROUPS = {
  notepad: { group: "Classics" },
  calc: { group: "Classics" },
  mspaint98: { group: "Win98 Accessories", label: "Paint (Win98)" },
  wordpad: { group: "Win98 Accessories" },
  regedit: { group: "Win98 Accessories" },
  taskman: { group: "Win98 Accessories" },
  sndrec32_98: { group: "Win98 Accessories", label: "Sound Recorder (98)" },
  freecell: { group: "Entertainment Pack" },
  sol: { group: "Entertainment Pack" },
  cruel: { group: "Entertainment Pack" },
  golf: { group: "Entertainment Pack" },
  pegged: { group: "Entertainment Pack" },
  snake: { group: "Entertainment Pack", label: "Rattler Race" },
  wep16_rodent: { group: "Entertainment Pack" },
  wep16_jezzball: { group: "Entertainment Pack" },
  taipei: { group: "Entertainment Pack" },
  tictac: { group: "Entertainment Pack" },
  reversi: { group: "Entertainment Pack" },
  winmine_wep: { group: "Entertainment Pack" },
  ski32: { group: "Other" },
  pinball: { group: "Other", label: "Space Cadet Pinball" },
  spider: { group: "Plus! 98" },
  marbles: { group: "Plus! 98" },
  bricks: { group: "WEP Community" },
  empipe: { group: "WEP Community" },
  funtris: { group: "WEP Community" },
  peaks: { group: "WEP Community" },
  pyramid: { group: "WEP Community" },
  fourstones: { group: "WEP Community" },
  cwordzap: { group: "WEP Community" },
  qblackjack: { group: "WEP Community" },
  dxball: { group: "Freeware" },
  blobby_volley: { group: "Freeware" },
  winamp: { group: "Multimedia" },
  starcraft_shareware: { group: "Game Demos" },
  diablo_shareware: { group: "Game Demos" },
  heroes2_demo: { group: "Game Demos" },
  rct: { group: "Games" },
  quake2_demo: { group: "Game Demos" },
  quake3_demo: { group: "Game Demos" },
  halflife_uplink: { group: "Game Demos" },
  nfs2se_glide_demo: { group: "Game Demos" },
  nfs3_glide_demo: { group: "Game Demos" },
  simcity2000_demo: { group: "Game Demos" },
  moorhuhn: { group: "Freeware" },
  hexen2_demo: { group: "Game Demos" },
  aoe1: { group: "Game Demos" },
  red_alert_95_demo: { group: "Game Demos" },
  gta2_demo: { group: "Game Demos" },
};

// The Screen Savers applet (an in-engine WAT applet, `watApp`) is a picker
// over these programs; the catalog lists each one directly instead.
/** @type {Record<string, string>} */
const SAVER_LABELS = {
  scr_architec: "Architecture",
  scr_cathy: "Cathy",
  scr_cityscap: "Cityscape",
  scr_corbis: "Corbis",
  scr_doonbury: "Doonesbury",
  scr_fallingl: "Falling Leaves",
  scr_fashion: "Fashion",
  scr_foxtrot: "FoxTrot",
  scr_ga_saver: "Garfield",
  scr_geometry: "Geometry",
  scr_horror: "Horror",
  scr_jazz: "Jazz",
  scr_oasaver: "Online Art",
  scr_peanuts: "Peanuts",
  scr_phodisc: "PhotoDisc",
  scr_rockroll: "Rock & Roll",
  scr_scifi: "Science Fiction",
  scr_win98: "Windows 98",
  scr_wotravel: "World Traveler",
};

const FileSchema = z.union([
  z.string(),
  z
    .object({
      url: z.string(),
      vfsPath: z.string().optional(),
      vfsPaths: z.array(z.string()).optional(),
      decodeImage: z.boolean().optional(),
    })
    .loose(),
]);
const RegSchema = z.object({
  keyPath: z.string(),
  valueName: z.string(),
  type: z.number(),
  data: z.union([z.string(), z.number(), z.array(z.number())]),
});
const IniSchema = z.object({
  fileName: z.string(),
  section: z.string(),
  key: z.string(),
  value: z.union([z.string(), z.number()]),
});
const AppSchema = z
  .object({
    exe: z.string(),
    dlls: z.array(z.string()).optional(),
    files: z.array(FileSchema).optional(),
    args: z.string().optional(),
    winver: z.number().optional(),
    requiredFiles: z.boolean().optional(),
    localFileManifest: z.string().optional(),
    startupRegistry: z.array(RegSchema).optional(),
    startupIni: z.array(IniSchema).optional(),
    environment: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    win16Modules: z.array(z.string()).optional(),
    desktopColorDepth: z.number().optional(),
    ansiCodePage: z.number().optional(),
    iconFile: z.string().optional(),
  })
  .loose();
const ManifestSchema = z.object({
  schemaVersion: z.literal(1),
  files: z.array(
    z
      .object({
        url: z.string(),
        vfsPath: z.string().optional(),
        vfsPaths: z.array(z.string()).optional(),
        decodeImage: z.boolean().optional(),
      })
      .loose(),
  ),
  registry: z.record(z.string(), z.string()).optional(),
});

/** The host publishes a path with spaces under its space-free name. */
/** @param {string} url */
function spaceFree(url) {
  return /[ ]|%20/i.test(url) ? url.replace(/%20/gi, "_").replace(/ /g, "_") : null;
}

/** @param {string} rel */
async function fetchManifest(rel) {
  const url = new URL(rel, ASSET_HOST).href;
  let resp = await fetch(url);
  const alt = spaceFree(url);
  if (resp.status === 404 && alt) resp = await fetch(alt);
  if (!resp.ok) throw new Error(`manifest ${rel}: HTTP ${String(resp.status)}`);
  return ManifestSchema.parse(await resp.json());
}

/** @param {unknown} f */
function pathsOf(f) {
  if (typeof f !== "object" || f === null) return [];
  const o = /** @type {{vfsPath?: string, vfsPaths?: string[]}} */ (f);
  return [...(o.vfsPaths ?? []), ...(o.vfsPath ? [o.vfsPath] : [])].map((p) =>
    p.toLowerCase().replace(/\//g, "\\"),
  );
}

/** @import {WineDemo, WineDemoFile} from "../apps/berrrywine/catalog.ts" */

/**
 * @param {z.infer<typeof FileSchema>} f
 * @returns {WineDemoFile}
 */
function cleanFile(f) {
  if (typeof f === "string") return f;
  /** @type {Exclude<WineDemoFile, string>} */
  const out = { url: f.url };
  if (f.vfsPaths?.length) out.vfsPaths = f.vfsPaths;
  else if (f.vfsPath) out.vfsPath = f.vfsPath;
  if (f.decodeImage) out.decodeImage = true;
  return out;
}

/**
 * @param {string} id
 * @param {string} label
 * @param {string} group
 * @returns {Promise<WineDemo>}
 */
async function entryFor(id, label, group) {
  const raw = registry.APPS[id];
  if (!raw) throw new Error(`${id}: not in the registry`);
  const app = AppSchema.parse(raw);
  /** @type {WineDemo} */
  const out = { id, label, group, exe: app.exe };
  if (app.dlls?.length) out.dlls = app.dlls;
  /** @type {z.infer<typeof FileSchema>[]} */
  let files = app.files ?? [];
  /** @type {WineDemo["registry"]} */
  const reg = (app.startupRegistry ?? []).map((r) => ({ ...r }));
  if (app.localFileManifest) {
    const manifest = await fetchManifest(app.localFileManifest);
    const dir = app.localFileManifest.slice(0, app.localFileManifest.lastIndexOf("/") + 1);
    const claimed = new Set(files.flatMap(pathsOf));
    const extra = manifest.files
      .map((f) => ({ ...f, url: dir + f.url }))
      .filter((f) => !pathsOf(f).some((p) => claimed.has(p)));
    files = [...files, ...extra];
    if (manifest.registry) out.registryStore = manifest.registry;
  }
  if (files.length) out.files = files.map(cleanFile);
  if (app.args) out.args = app.args;
  if (app.winver) out.winver = app.winver;
  if (app.requiredFiles) out.requiredFiles = true;
  if (reg.length) out.registry = reg;
  if (app.startupIni?.length) out.ini = app.startupIni;
  if (app.environment && Object.keys(app.environment).length) {
    out.environment = Object.fromEntries(
      Object.entries(app.environment).map(([k, v]) => [k, String(v)]),
    );
  }
  if (app.win16Modules?.length) out.win16Modules = app.win16Modules;
  if (app.desktopColorDepth === 8) out.desktopColorDepth = 8;
  if (app.ansiCodePage) out.ansiCodePage = app.ansiCodePage;
  if (app.iconFile) out.iconFile = app.iconFile;
  return out;
}

/** @type {Array<[string, string, string]>} */
const wanted = [];
for (const [id, label] of registry.DESKTOP_APPS) {
  if (id === "screensavers") {
    const launches = z.array(z.string()).parse(registry.APPS[id]?.["launches"]);
    for (const scr of launches) wanted.push([scr, SAVER_LABELS[scr] ?? scr, "Screen Savers"]);
    continue;
  }
  const meta = DESKTOP_GROUPS[id];
  if (!meta) throw new Error(`${id}: new upstream desktop program — give it a group`);
  wanted.push([id, meta.label ?? label, meta.group]);
}
for (const carried of CARRIED_IDS) {
  if (!wanted.some(([id]) => id === carried[0])) wanted.push(carried);
}

/**
 * Whether the asset host serves this file (under its space-free name, or as
 * 10 MB parts). A program whose exe it does not serve — a fixture upstream
 * keeps on its own machine because its licence grants no redistribution —
 * cannot be installed, so it is left out and reported.
 * @param {string} rel
 */
async function served(rel) {
  const names = rel.includes(" ") ? [rel, rel.replace(/ /g, "_")] : [rel];
  for (const name of names) {
    for (const candidate of [name, `${name}.part000`]) {
      const url = ASSET_HOST + candidate.split("/").map(encodeURIComponent).join("/");
      const resp = await fetch(url, {
        headers: { Range: "bytes=0-1", "Accept-Encoding": "identity" },
      });
      const ok = resp.ok;
      await resp.arrayBuffer().catch(() => null);
      if (ok) return true;
    }
  }
  return false;
}

// A 16-bit (NE) program's DLLs are in no registry list: berrry.wine's page
// fetches, from the exe's own folder, every module the exe's
// module-reference table names plus the entry's `win16Modules`. This
// catalog installs ahead of time, so it resolves that set here with the
// engine's own helpers and lists what the host has as ordinary files.
/**
 * @param {string} file
 * @param {string} name
 * @returns {(arg: unknown) => unknown}
 */
function engineHelper(file, name) {
  /** @type {unknown} */ const mod = require(path.resolve(FORK, file));
  /** @type {unknown} */ const fn = mod && typeof mod === "object" ? Reflect.get(mod, name) : null;
  if (typeof fn !== "function") throw new Error(`${file} has no ${name}`);
  return (arg) => {
    /** @type {unknown} */ const out = Reflect.apply(fn, mod, [arg]);
    return out;
  };
}
const win16StageableModules = engineHelper("lib/dll-loader.js", "win16StageableModules");
const win16FileCandidates = engineHelper("lib/vfs-seed.js", "win16FileCandidates");

/** @param {string} rel */
async function fetchAsset(rel) {
  const resp = await fetch(ASSET_HOST + rel.split("/").map(encodeURIComponent).join("/"));
  if (!resp.ok) {
    await resp.arrayBuffer().catch(() => null);
    return null;
  }
  return new Uint8Array(await resp.arrayBuffer());
}

/** @param {WineDemo} entry */
async function addWin16Modules(entry) {
  const exe = await fetchAsset(entry.exe);
  if (!exe) return;
  const lfanew = exe.length >= 0x40 ? new DataView(exe.buffer).getUint32(0x3c, true) : 0;
  if (exe[lfanew] !== 0x4e || exe[lfanew + 1] !== 0x45) return; // not "NE"
  const names = new Set([
    ...z.array(z.string()).parse(win16StageableModules(exe) ?? []),
    ...(entry.win16Modules ?? []),
  ]);
  const dir = entry.exe.slice(0, entry.exe.lastIndexOf("/") + 1);
  const have = new Set(
    (entry.files ?? []).map((f) => (typeof f === "string" ? f : f.url).toLowerCase()),
  );
  for (const name of names) {
    for (const file of z.array(z.string()).parse(win16FileCandidates(name))) {
      const rel = dir + file;
      if (have.has(rel.toLowerCase())) break;
      if (await served(rel)) {
        (entry.files ??= []).push(rel);
        have.add(rel.toLowerCase());
        break;
      }
    }
  }
}

/** @type {WineDemo[]} */
const entries = [];
/** @type {string[]} */
const unserved = [];
// What the catalog listed before this run: a carried program whose current
// registry entry points at files the host no longer serves keeps the entry
// that worked.
const previous = new Map(
  /** @type {{ WINE_DEMOS: WineDemo[] }} */ (
    await import("../apps/berrrywine/catalog.ts")
  ).WINE_DEMOS.map((d) => [d.id, d]),
);
for (const [id, label, group] of wanted) {
  const entry = await entryFor(id, label, group);
  const prior = previous.get(id);
  if (await served(entry.exe)) {
    await addWin16Modules(entry);
    entries.push(entry);
  } else if (prior && (await served(prior.exe))) entries.push({ ...prior, label, group });
  else unserved.push(`${id} (${entry.exe})`);
}
if (unserved.length) {
  console.log(`left out ${String(unserved.length)} program(s) the asset host does not serve:`);
  for (const u of unserved) console.log(`  - ${u}`);
}

const forkRef = (() => {
  try {
    const head = fs.readFileSync(path.join(FORK, ".git/HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head;
    return fs.readFileSync(path.join(FORK, ".git", head.slice(5)), "utf8").trim();
  } catch {
    return "unknown";
  }
})();

const ts = `// GENERATED by scripts/build-wine-catalog.mjs — do not hand-edit.
// Source: lib/apps.js of codebutler/berrry-wine ${forkRef}, with the file
// manifests of its big demos from ${ASSET_HOST}. ${String(entries.length)} programs.

/** A data file: a bare path lands flat at C:\\<basename>; an object pins
 *  one or more guest paths (subdirectories, aliases). */
export type WineDemoFile =
  | string
  | { url: string; vfsPath?: string; vfsPaths?: string[]; decodeImage?: boolean };

/** A registry value the program's installer would have written. */
export interface WineRegistryValue {
  keyPath: string;
  valueName: string;
  /** REG_SZ 1, REG_BINARY 3, REG_DWORD 4, … */
  type: number;
  data: string | number | number[];
}

/** An INI value the program's installer would have written. */
export interface WineIniValue {
  fileName: string;
  section: string;
  key: string;
  value: string | number;
}

export interface WineDemo {
  id: string;
  label: string;
  group: string;
  /** Remote path of the exe, relative to the asset host. */
  exe: string;
  /** Remote paths of DLLs to load alongside the exe. */
  dlls?: string[];
  files?: WineDemoFile[];
  /** Extra command line (screensavers boot with "/s"). */
  args?: string;
  /** GetVersion override the program needs. */
  winver?: number;
  /** Abort the install if any data file fails to download. */
  requiredFiles?: boolean;
  /** Registry values set before the program starts. */
  registry?: WineRegistryValue[];
  /** A whole registry store the media's installer wrote (storage.js keys). */
  registryStore?: Record<string, string>;
  /** INI values set before the program starts. */
  ini?: WineIniValue[];
  /** Process environment variables. */
  environment?: Record<string, string>;
  /** Win16 modules an NE program links beside its own. */
  win16Modules?: string[];
  /** The display depth the program needs (8: a 256-colour desktop). */
  desktopColorDepth?: 8;
  /** The process ANSI code page (950: Big5). */
  ansiCodePage?: number;
  /** A .ico on the asset host to show for the program instead of the
   *  exe's own icon (scripts/extract-wine-catalog-icons.mjs). */
  iconFile?: string;
  /** Same-origin base URL (trailing slash). When set, install fetches from
   *  here instead of the asset host's CORP proxy — used by catalog-local.ts. */
  localBase?: string;
}

export const WINE_DEMOS: WineDemo[] = ${JSON.stringify(entries, null, 2)};

export const WINE_DEMO_GROUPS: string[] = [...new Set(WINE_DEMOS.map((d) => d.group))];
`;
fs.writeFileSync(OUT, ts);
// The repository's formatter owns the layout of the generated file.
spawnSync(
  fileURLToPath(new URL("../node_modules/.bin/oxfmt", import.meta.url)),
  ["--write", fileURLToPath(OUT)],
  {
    stdio: "inherit",
  },
);
console.log(`wrote ${String(entries.length)} programs`);
