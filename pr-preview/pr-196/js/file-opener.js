// File opener — the single entry point for "the user wants to open this
// VFS entry". Replaces the ad-hoc cb-open-doc / cb-open-page /
// cb-open-music / cb-open-folder event dance.
//
// Model: classic Mac creator/type. Each VFS entry carries a `type`
// (already canonical — 'music', 'page', 'webpage', 'folder', 'shortcut',
// 'image', etc.), and may carry an optional `creator` (the app id that
// owns the file by default — set when the file is written).
//
// Resolution order in openEntry(entry):
//   1. alias        → resolveAlias → recurse on the resolved entry
//   2. app/game     → openApp(entry.appId)         (launch semantics)
//   3. wallpaper    → setWallpaper(entry.appId)
//   4. saver        → activateSaver(entry.appId) — full takeover
//   5. shortcut     → URL → new tab; VFS path → stat + recurse
//   6. file         → open via object URL (browser picks inline or DL)
//   7. creator      → APPS[entry.creator].openFile()  (overrides type)
//   8. opens lookup → first app whose `opens` includes entry.type
//   9. else         → console warn (no handler)
//
// Apps register file-handler bindings in app-registry.js:
//   {
//     opens: ['music'],                       // type codes this app handles
//     openFile: (mod, entry) => mod.openMusic(entry),
//   }
//
// The opener uses the shared loadAppModule cache so opening a file
// double-clicks the same module instance the Start menu would.

import { APPS, openApp, loadAppModule } from "./app-registry.js";
import { stat as vfsStat, resolveAlias } from "./vfs/index.js";
import { alertDialog } from "./dialog.js";
import { appHandlesAsSecondary } from "./file-handlers.js";
import { ARCHIVE_EXTS } from "./apps/archiver/manifest.js";
import { ROM_EXTS } from "./apps/retro/manifest.js";

function appForType(type) {
  for (const [id, app] of Object.entries(APPS)) {
    if (Array.isArray(app.opens) && app.opens.includes(type)) return id;
  }
  return null;
}

// The DEFAULT opener for a file-like entry — the same resolution
// openEntry() uses for the type === "file" branch and the
// creator/opens branch. Returns an app id or null. App-like /
// indirection types (app, game, wallpaper, saver, alias, shortcut)
// open themselves and have no file-handler app, so they return null.
function defaultAppFor(entry) {
  if (!entry) return null;
  if (entry.type === "file") {
    if (entry.creator && APPS[entry.creator]) return entry.creator;
    const fileName = entry.origName || entry.name || "";
    const isPdf = entry.mime === "application/pdf" || /\.pdf$/i.test(fileName);
    if (isPdf) return "viewer";
    // DOS executables → DOSBox (mounts onto C: and runs). Archives (.zip)
    // are NOT auto-routed — DOSBox can still open them, but only as an
    // "Open With" secondary handler (see its manifest's secondaryOpens),
    // not the default for every zip.
    const isDos = /\.(exe|com|bat)$/i.test(fileName);
    if (isDos) return "dosbox";
    // Disc images mount as removable volumes (see the .iso branch in
    // openEntry), not via a file-handler app — Archiver remains an
    // "Open With ▸" secondary for browse/extract.
    if (/\.iso$/i.test(fileName)) return null;
    // Archives (.zip/.rar/.7z/.tar.gz/…) → Archiver, which browses and
    // extracts them. Matched on the trailing extension.
    const lower = fileName.toLowerCase();
    if (ARCHIVE_EXTS.some((ext) => lower.endsWith("." + ext))) return "archiver";
    // Console ROMs (.nes/.sfc/.gb/.gba/…) → Retro, the multi-system emulator.
    if (ROM_EXTS.some((ext) => lower.endsWith("." + ext))) return "retro";
    return null;
  }
  if (entry.creator && APPS[entry.creator]) return entry.creator;
  return appForType(entry.type);
}

// Disc images route to the mount action, not an app. The pseudo-id lets
// "Open With ▸" list the mount verb as the default candidate alongside
// real app handlers (Archiver); openEntryWith special-cases it.
const MOUNT_ISO_ID = "__mount-iso";

function isIsoEntry(entry) {
  return entry?.type === "file" && /\.iso$/i.test(entry.origName || entry.name || "");
}

async function mountAndOpenIso(entry) {
  const { mountIso } = await import("./vfs/iso-mount.js");
  try {
    const volPath = await mountIso(entry);
    const vol = await vfsStat(volPath);
    if (vol) return openEntry(vol);
  } catch (err) {
    showOpenError(
      `Can’t mount “${entryName(entry)}” — ${err?.message || "not a readable disc image"}.`,
      entry,
    );
  }
}

// Types that open themselves (launch / indirection) rather than via a
// file-handler app — no "Open With" candidates apply.
const SELF_OPENING_TYPES = new Set(["app", "game", "wallpaper", "saver", "alias", "shortcut"]);

// The apps that can open `entry`: the default handler first (isDefault:
// true, when one exists), then any apps that declared this entry under
// `secondaryOpens`. Each result is { id, label, icon, isDefault }.
// Empty for self-opening types and for entries nothing handles. The
// context menu builds its "Open With ▸" submenu from this.
export function candidateAppsFor(entry) {
  if (!entry || !entry.type || SELF_OPENING_TYPES.has(entry.type)) return [];
  const out = [];
  const seen = new Set();
  const add = (id, isDefault) => {
    if (!id || seen.has(id) || !APPS[id]) return;
    seen.add(id);
    out.push({ id, label: APPS[id].label || id, icon: APPS[id].icon || null, isDefault });
  };
  if (isIsoEntry(entry)) {
    out.push({ id: MOUNT_ISO_ID, label: "Mount Image", icon: "px-cd", isDefault: true });
  }
  add(defaultAppFor(entry), true);
  for (const [id, app] of Object.entries(APPS)) {
    if (appHandlesAsSecondary(app, entry)) add(id, false);
  }
  return out;
}

function entryName(entry) {
  return entry?.label || entry?.name || entry?.path || "this file";
}

function showOpenError(message, entry) {
  console.warn("[file-opener]", message, entry);
  alertDialog(message, { title: "Can’t open" });
}

async function openViaApp(appId, entry) {
  const app = APPS[appId];
  if (!app) {
    showOpenError(`Can’t open “${entryName(entry)}” — the “${appId}” app isn’t installed.`, entry);
    return;
  }
  const mod = await loadAppModule(appId);
  if (typeof mod.openFile !== "function") {
    showOpenError(
      `Can’t open “${entryName(entry)}” — “${app.label || appId}” doesn’t know how to open files.`,
      entry,
    );
    return;
  }
  return mod.openFile(entry);
}

export async function openEntry(entry) {
  if (!entry) return;

  // 1. Aliases: resolve once and re-dispatch.
  if (entry.type === "alias") {
    const resolved = await resolveAlias(entry.path);
    if (!resolved) {
      const err = /** @type {Error & { entry?: any }} */ (new Error("Broken alias: " + entry.path));
      err.code = "EBROKENALIAS";
      err.entry = entry;
      throw err;
    }
    return openEntry(resolved);
  }

  // 2-4. App-like entries — launch semantics, not file-open.
  if (entry.type === "app" || entry.type === "game") {
    if (entry.appId) openApp(entry.appId);
    return;
  }
  if (entry.type === "wallpaper") {
    if (entry.appId) {
      const { setWallpaper } = await import("./desktop/wallpaper.js");
      await setWallpaper(entry.appId);
    }
    return;
  }
  if (entry.type === "saver") {
    if (entry.appId) {
      const { activateSaver } = await import("./screensaver-orchestrator.js");
      activateSaver(entry.appId);
    }
    return;
  }

  // 5. Shortcuts: target may be a URL (http(s) → new tab; custom
  // scheme → url-schemes dispatcher) or a VFS path → stat + recurse.
  if (entry.type === "shortcut") {
    if (!entry.target) return;
    if (/^https?:\/\//i.test(entry.target)) {
      window.open(entry.target, "_blank", "noopener");
      return;
    }
    const { parseSchemeUrl, hasScheme, dispatchUrl } = await import("./url-schemes.js");
    const parsed = parseSchemeUrl(entry.target);
    if (parsed && hasScheme(parsed.scheme)) {
      await dispatchUrl(entry.target);
      return;
    }
    const resolved = await vfsStat(entry.target);
    if (resolved) return openEntry(resolved);
    return;
  }

  // 6. Generic file (catch-all for OS-dragged PDFs / archives /
  // unknown). No app handles them structurally — go through vfs.readURL
  // and hand the browser an object URL in a new tab. Audio/video have
  // their own types (`music`/`movie`) and route through the regular
  // creator/opens lookup below.
  if (entry.type === "file") {
    // Disc images: mount as a removable volume at /<Volume Name> and
    // open the volume's folder. Eject lives in the icon context menu.
    if (isIsoEntry(entry)) return mountAndOpenIso(entry);
    // An app may claim catch-all `file` records via creator (set at
    // import time — e.g. Viewer for PDFs). mime/extension is the fallback
    // for PDFs written before that binding existed.
    const fileApp = defaultAppFor(entry);
    if (fileApp) return openViaApp(fileApp, entry);

    const { readURL } = await import("./vfs/index.js");
    const url = await readURL(entry.path).catch((err) => {
      showOpenError(`Can’t open “${entryName(entry)}” — ${err?.message || "read failed"}.`, entry);
      return null;
    });
    if (!url) return;
    const w = window.open(url, "_blank", "noopener");
    if (!w) {
      // Popup blocked — fall back to a synthetic download link click.
      const a = document.createElement("a");
      a.href = url;
      a.download = entry.origName || entry.name || "file";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    return;
  }

  // 7-8. Creator first, then type-based lookup.
  const appId = defaultAppFor(entry);
  if (!appId) {
    showOpenError(
      `Can’t open “${entryName(entry)}” — no app handles files of type “${entry.type}”.`,
      entry,
    );
    return;
  }
  return openViaApp(appId, entry);
}

// Open `entry` with a specific app — the "Open With ▸" seam. Bypasses
// the default-routing in openEntry and hands the entry straight to the
// chosen app's openFile(). Used by the context-menu submenu built from
// candidateAppsFor(). Surfaces the same "doesn't know how to open files"
// error as a double-click if the app lacks an openFile hook.
export async function openEntryWith(appId, entry) {
  if (!entry) return;
  if (appId === MOUNT_ISO_ID) return mountAndOpenIso(entry);
  return openViaApp(appId, entry);
}
