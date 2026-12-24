import { propertyAt } from "../../../std/record.ts";
// File opener — the single entry point for "the user wants to open this
// VFS entry". Replaces the ad-hoc yore-open-doc / yore-open-page /
// yore-open-music / yore-open-folder event dance.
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
//   5. shortcut     → URL → owning app; VFS path → stat + recurse
//   6. file         → creator/mime/ext handler; sniff contested extensions
//                     and unresolved files; else "Open With…" dialog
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

import { fileOpenersHost } from "../../../platform/file-openers.ts";
import { APPS, openApp } from "../../apps.ts";
import { startFrom } from "../../apps/internal/start-window.ts";
import { stat as vfsStat, resolveAlias } from "../../files.ts";
import type { DialogParent } from "../../dialog.ts";
import { appHandlesAsSecondary } from "./file-handlers.ts";
import type { VfsFileLike } from "./mounters.ts";
import { YoreError } from "../../../std/errors.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { dropletOfFile } from "../../scripting/internal/droplet-files.ts";
import { hasDropletStamp } from "../../scripting/internal/droplet-manifest.ts";
import { entryName, openWithApp, showOpenError, type OpenableEntry } from "./open-with-app.ts";
import { loadOpenWithChooser } from "./open-with-chooser.ts";
import {
  extensionClaimants,
  needsContentDetection,
  resolveFileHandler,
} from "./file-opener-policy.ts";

export type { OpenableEntry } from "./open-with-app.ts";

class BrokenAliasError extends YoreError<"EBROKENALIAS"> {
  readonly entry: OpenableEntry;

  constructor(entry: OpenableEntry) {
    super(`Broken alias: ${String(entry.path)}`, "EBROKENALIAS");
    this.entry = entry;
  }
}

function appForType(type: string | undefined) {
  if (!type) return null;
  for (const [id, app] of Object.entries(APPS)) {
    if (Array.isArray(app.opens) && app.opens.includes(type)) return id;
  }
  return null;
}

// Default opener for a `file` entry — discovered from app manifests'
// `openMimes` / `openExts` lists (registration order wins on overlap),
// so adding a handler app means touching its manifest only. Mime
// matches outrank extension matches: a mime is asserted by whatever
// produced the file, a name is just a name.
function appForMime(mime: string) {
  if (!mime) return null;
  for (const [id, app] of Object.entries(APPS)) {
    if (Array.isArray(app.openMimes) && app.openMimes.includes(mime)) return id;
  }
  return null;
}

function appForExt(fileName: string) {
  const lower = fileName.toLowerCase();
  for (const [id, app] of Object.entries(APPS)) {
    if (Array.isArray(app.openExts) && app.openExts.some((ext) => lower.endsWith("." + ext))) {
      return id;
    }
  }
  return null;
}

// Content-sniff an unresolved or contested `file` entry. The stored mime is
// often missing or useless — the terminal writes
// `application/octet-stream` for every `>` redirect — so run the detection
// chain (type-detect.js: VFS plugins first, then libmagic, authoritative
// over extension). A plugin may name its opener directly (detection.openWith
// — e.g. classic-mac routing Mac software to Executor); otherwise the
// recovered mime re-resolves through openMimes (a plain-text file lands in
// Text). Returns the full Detection or null (unreadable / unidentified).
async function sniffEntry(entry: OpenableEntry) {
  try {
    const { detectEntry } = await import("./type-detect.ts");
    return await detectEntry(entry);
  } catch {
    return null;
  }
}

function debugResolution(entry: OpenableEntry, app: string | null, detected: unknown) {
  try {
    if (readLocalStorage("yore.files.openerDebug") === "1") {
      console.debug("[files-opener]", entry.path, {
        creator: entry.creator,
        mime: entry.mime,
        app,
        detected,
      });
    }
  } catch {
    // Storage may be unavailable in an embedded host.
  }
}

/** The apps the system says open `entry`, where it says (Linux); a document
 *  marked with the app that made it opens in that one first. */
async function systemOpeners(entry: OpenableEntry): Promise<string[]> {
  const host = fileOpenersHost();
  if (!host || entry.type !== "file" || !entry.path) return [];
  const name = entry.origName || entry.name || "";
  let ids = host.openers({ name });
  // A name that says nothing: what is in it does.
  if (!ids.length) {
    const mime = (await sniffEntry(entry))?.mime ?? entry.mime;
    if (mime) ids = host.openers({ name, mime });
  }
  const creator = creatorOf(entry);
  return [...new Set([...(creator ? [creator] : []), ...ids])].filter((id) => propertyAt(APPS, id));
}

// One asynchronous default decision for both double-click and Open With.
// The ordinary metadata route stays synchronous until it needs a sniff.
async function resolvedDefaultAppFor(entry: OpenableEntry): Promise<string | null> {
  const [systems] = await systemOpeners(entry);
  if (systems) return systems;
  const metadataApp = defaultAppFor(entry);
  // The policy reads `creator` too.
  const file = { ...entry, creator: creatorOf(entry) };
  if (entry.type !== "file" || (metadataApp && !needsContentDetection(file, APPS))) {
    return metadataApp;
  }
  const detection = await sniffEntry(entry);
  const app = resolveFileHandler(file, APPS, detection);
  debugResolution(entry, app, detection);
  return app;
}

/** The app a record names as its creator, or null. A script or project names a
 *  droplet only when it is that droplet's own file: the stamp travels with a
 *  copy, and a neighbor may send one. */
function creatorOf(entry: OpenableEntry): string | null {
  const creator = hasDropletStamp(entry) ? dropletOfFile(entry) : entry.creator;
  return typeof creator === "string" && propertyAt(APPS, creator) ? creator : null;
}

// The DEFAULT opener for a file-like entry — the same resolution
// openEntry() uses for the type === "file" branch and the
// creator/opens branch. Returns an app id or null. App-like /
// indirection types (app, game, wallpaper, saver, alias, shortcut)
// open themselves and have no file-handler app, so they return null.
function defaultAppFor(entry: OpenableEntry | null | undefined): string | null {
  if (!entry) return null;
  if (entry.launchable) return null;
  const creator = creatorOf(entry);
  if (entry.type === "file") {
    if (creator) return creator;
    const fileName = entry.origName || entry.name || "";
    // No app claims .iso as default — disc images mount as removable
    // volumes (the isIsoEntry branch in openEntry); Archiver lists it
    // in secondaryOpens only.
    return appForMime(entry.mime || "") || appForExt(fileName);
  }
  if (creator) return creator;
  return appForType(entry.type);
}

// Disc images route to the mount action, not an app. The pseudo-id lets
// "Open With ▸" list the mount verb as the default candidate alongside
// real app handlers (Archiver); openEntryWith special-cases it.
const MOUNT_ISO_ID = "__mount-iso";

function isIsoEntry(entry: OpenableEntry | null | undefined) {
  return entry?.type === "file" && /\.iso$/i.test(entry.origName || entry.name || "");
}

async function mountAndOpenIso(
  entry: OpenableEntry,
  parent: DialogParent = null,
): Promise<unknown> {
  const { mountEntry } = await import("./mounters.ts");
  try {
    const volPath = await mountEntry(entry as VfsFileLike);
    const vol = await vfsStat(volPath);
    if (vol) return await openEntry(vol, parent);
  } catch (err) {
    showOpenError(
      `Can’t mount “${entryName(entry)}” — ${(err instanceof Error && err.message) || "not a readable disc image"}.`,
      entry,
      parent,
    );
  }
  return undefined;
}

// Types that open themselves (launch / indirection) rather than via a
// file-handler app — no "Open With" candidates apply.
const SELF_OPENING_TYPES = new Set(["app", "wallpaper", "saver", "alias", "shortcut"]);

// The apps that can open `entry`: the default handler first (isDefault:
// true, when one exists), then other extension claimants and apps that
// declared this entry under `secondaryOpens`. Each result is
// { id, label, icon, isDefault }.
// Empty for self-opening types and for entries nothing handles. The
// context menu builds its "Open With ▸" submenu from this.
export async function candidateAppsFor(entry: OpenableEntry | null | undefined) {
  if (!entry || !entry.type || SELF_OPENING_TYPES.has(entry.type)) return [];
  const out: Array<{ id: string; label: string; icon: string | null; isDefault: boolean }> = [];
  const seen = new Set<string>();
  const add = (id: string | null, isDefault: boolean) => {
    if (!id || seen.has(id) || !propertyAt(APPS, id)) return;
    seen.add(id);
    const app = APPS[id];
    if (!app) throw new Error(`File opener app ${id} is missing`);
    out.push({ id, label: app.label || id, icon: app.icon || null, isDefault });
  };
  if (isIsoEntry(entry)) {
    out.push({ id: MOUNT_ISO_ID, label: "Mount Image", icon: "px-cd", isDefault: true });
  }
  if (entry.launchable) {
    out.push({ id: entry.appId ?? "", label: "Launch App", icon: null, isDefault: true });
    seen.add(entry.appId ?? "");
  }
  add(await resolvedDefaultAppFor(entry), true);
  for (const id of await systemOpeners(entry)) add(id, false);
  if (entry.type === "file") {
    for (const id of extensionClaimants(entry.origName || entry.name || "", APPS)) add(id, false);
  }
  for (const [id, app] of Object.entries(APPS)) {
    if (appHandlesAsSecondary(app, entry)) add(id, false);
  }
  return out;
}

// An alias, shortcut or startup item that points into Neighbors is an
// explicit open: its host is connected and its share mounted first, through
// the Neighbors service's one helper for that. When that fails, the host's
// folder opens instead, where its state panel says why (and offers Try
// Again). A host that is not on the network at all goes on, so the usual
// "broken alias" report covers it. Returns whether the open should go on.
async function readyNeighborTarget(path: string, parent: DialogParent): Promise<boolean> {
  if (!path.startsWith("/Neighbors/")) return true;
  const { ensureMounted } = await import("../../neighbors/internal/service.ts");
  const outcome = await ensureMounted(path, { parent });
  if ("ok" in outcome) return true;
  if (!("error" in outcome)) return false;
  if (!outcome.hostPath) return true;
  const host = await vfsStat(outcome.hostPath).catch(() => null);
  if (host) await openWithApp("filer", host, parent);
  return false;
}

import { fileOpenerWorkerTransport } from "./opener-transport.ts";

const startApp = (id: string, parent: DialogParent) => startFrom(parent, id, () => openApp(id));

/** `parent` is the window the open was requested from (a Filer folder), so any
 *  chooser, question or failure it raises is a sheet on that window. Desktop icons, URL
 *  dispatch and droplets pass nothing and keep centered screen modals. */
export async function openEntry(
  entry: OpenableEntry | null | undefined,
  parent: DialogParent = null,
): Promise<unknown> {
  const remote = fileOpenerWorkerTransport();
  if (remote) return remote.openEntry(entry, parent);
  if (!entry) return;

  // 1. Aliases: resolve once and re-dispatch.
  if (entry.type === "alias") {
    if (typeof entry.target === "string" && !(await readyNeighborTarget(entry.target, parent)))
      return;
    const resolved = await resolveAlias(entry.path || "");
    if (!resolved) {
      throw new BrokenAliasError(entry);
    }
    return openEntry(resolved, parent);
  }

  // A file or folder in Neighbors opened from anywhere (a desktop icon, a
  // recent item, a droplet) is an explicit open too.
  if (typeof entry.path === "string" && !(await readyNeighborTarget(entry.path, parent))) return;

  // 2-4. App-like entries — launch semantics, not file-open.
  if (entry.type === "app" || entry.type === "game") {
    if (entry.appId) await startApp(entry.appId, parent);
    return;
  }
  if (entry.launchable) {
    if (entry.appId) await startApp(entry.appId, parent);
    return;
  }
  if (entry.type === "wallpaper") {
    if (entry.appId) {
      const { setWallpaper } = await import("../../wallpaper/internal/persistence.ts");
      await setWallpaper(entry.appId);
    }
    return;
  }
  if (entry.type === "saver") {
    if (entry.appId) {
      const { activateSaver } = await import("../../screensaver.ts");
      activateSaver(entry.appId);
    }
    return;
  }

  // 5. Shortcuts: URLs go through the scheme dispatcher (including web
  // addresses claimed by Surf); VFS paths are resolved recursively.
  if (entry.type === "shortcut") {
    // A listing from another computer tells no targets: the file itself does.
    const target = entry.target || (entry.path && (await vfsStat(entry.path))?.target);
    if (!target) {
      showOpenError(
        `Can’t open “${entryName(entry)}” — it does not say what it opens.`,
        entry,
        parent,
      );
      return;
    }
    // A neighbor's leads to a place in its folders or to a web page, and a
    // page goes to the browser: the dispatcher also opens apps, by an address
    // of theirs or one inside a web address.
    if (entry.path?.startsWith("/Neighbors/") && !target.startsWith("/")) {
      const { protocol } = URL.canParse(target) ? new URL(target) : { protocol: "" };
      if (protocol === "https:" || protocol === "http:") {
        const { Surf } = await import("../../scripting/clients.ts");
        await Surf.openTab({ url: target });
      } else {
        showOpenError(
          `Can’t open “${entryName(entry)}” — it does not lead to a web page.`,
          entry,
          parent,
        );
      }
      return;
    }
    const { parseSchemeUrl, hasScheme, dispatchUrl } = await import("../../urls.ts");
    const parsed = parseSchemeUrl(target);
    if (parsed && hasScheme(parsed.scheme)) {
      await dispatchUrl(target);
      return;
    }
    if (!(await readyNeighborTarget(target, parent))) return;
    const resolved = await vfsStat(target);
    if (resolved) return openEntry(resolved, parent);
    return;
  }

  // 6. Generic file (catch-all for OS-dragged blobs, terminal-written
  // files, unknown content). Resolve a handler from creator / mime /
  // extension, then content-sniff if that misses or several apps claim the
  // extension, to recover a real mime (the stored one is often
  // `application/octet-stream`). When
  // we know the type, open it in the right app; when we don't, ask the user
  // with an "Open With…" dialog rather than silently downloading. Audio/
  // video have their own types (`music`/`movie`) and route through the
  // regular creator/opens lookup below.
  if (entry.type === "file") {
    // Disc images: mount as a removable volume at /<Volume Name> and
    // open the volume's folder. Eject lives in the icon context menu.
    if (isIsoEntry(entry)) return mountAndOpenIso(entry, parent);
    // An app may claim catch-all `file` records via creator (set at
    // import time — e.g. Viewer for PDFs), mime, or extension.
    const fileApp = await resolvedDefaultAppFor(entry);
    if (fileApp) return openWithApp(fileApp, entry, parent);

    // Nothing handles it — let the user choose (or save to disk), where the
    // host provides a chooser (the desktop's Open With dialog).
    const chooser = loadOpenWithChooser();
    if (!chooser) {
      showOpenError(
        `Can’t open “${entryName(entry)}” — no app handles this file, and choosing one is not available here.`,
        entry,
        parent,
      );
      return;
    }
    return (await chooser)(entry, parent);
  }

  // 7-8. Creator first, then type-based lookup.
  const appId = defaultAppFor(entry);
  if (!appId) {
    showOpenError(
      `Can’t open “${entryName(entry)}” — no app handles files of type “${String(entry.type)}”.`,
      entry,
      parent,
    );
    return;
  }
  return openWithApp(appId, entry, parent);
}

// Open `entry` with a specific app — the "Open With ▸" seam. Bypasses
// the default-routing in openEntry and hands the entry straight to the
// chosen app's openFile(). Used by the context-menu submenu built from
// candidateAppsFor(). Surfaces the same "doesn't know how to open files"
// error as a double-click if the app lacks an openFile hook.
export async function openEntryWith(
  appId: string,
  entry: OpenableEntry | null | undefined,
  parent: DialogParent = null,
) {
  const remote = fileOpenerWorkerTransport();
  if (remote) return remote.openEntryWith(appId, entry, parent);
  if (!entry) return;
  if (appId === MOUNT_ISO_ID) return mountAndOpenIso(entry, parent);
  if (entry.launchable && appId === entry.appId) return openEntry(entry, parent);
  return openWithApp(appId, entry, parent);
}
