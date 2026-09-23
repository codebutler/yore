// First-boot "what does a fresh install look like" policy. Owns the
// default desktop layout and Quick Launch pins — system-wide curation,
// not the responsibility of any single app. App-owned content (e.g.
// the Notes scratch welcome) lives in that app's own module.
//
// Each section is gated by its own localStorage version key. Bumping
// the version re-seeds on next boot: the existing folder is wiped, the
// new defaults are written. Within a stable version, user changes
// survive (a deliberately emptied desktop stays empty).

import {
  list,
  stat,
  remove,
  write,
  patch,
  mkAlias,
  move,
  mkdir,
  appFolderIcon,
} from "./vfs/index.ts";
import { getIdentity, getSharedPaths, setSharedPaths } from "./net-fs/identity.ts";
import { DEFAULT_SHARED } from "./net-fs/protocol.ts";
import { SITE_ROOT } from "./net-web/config.ts";
import { APPS } from "./app-registry.ts";
import { ensurePublicIndex } from "./net-web/ensure-public.ts";
import { formerAppPathRewrites } from "./vfs/entries.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";
import { DROPLETS_DIR, madeAppRecord } from "./scripting/droplet-manifest.ts";

// Bump when the default desktop layout changes shape (icons added,
// removed, repositioned) — this drives a full wipe-and-reseed of
// /Home/Desktop, so it's only for changes that should apply to a FRESH
// profile. Adding an item to an already-seeded (existing) profile without
// destroying whatever else the user has on their desktop goes through
// DESKTOP_ALIASES_BACKFILL_VERSION below instead.
const DESKTOP_SEED_VERSION = 24;
const DESKTOP_SEED_VERSION_KEY = "yore.desktop-seed-version";
// One-time additive migration: Home and Neighbors used to be hard-coded
// builtin desktop icons (DOM-only, positions in localStorage); they're now
// standard seeded aliases like every other desktop icon (see DESKTOP_ITEMS
// below). Bumping DESKTOP_SEED_VERSION would wipe an established user's
// entire Desktop just to add two icons, so instead this backfills the two
// new aliases in place — once — for any profile that doesn't have them yet.
// A user who deletes one afterward keeps it deleted (the version guard
// only fires the backfill once, same shape as TYPE_MIGRATION_VERSION).
const DESKTOP_ALIASES_BACKFILL_VERSION = 1;
const DESKTOP_ALIASES_BACKFILL_KEY = "yore.desktop-aliases-backfill-version";
// Names covered by the backfill above — kept in sync with the "Home" and
// "Neighbors" entries in DESKTOP_ITEMS.
const DESKTOP_ALIASES_BACKFILL_NAMES = ["Home", "Neighbors"];
const QUICKLAUNCH_SEED_VERSION = 11;
const QUICKLAUNCH_SEED_VERSION_KEY = "yore.quicklaunch-seed-version";
const SHARED_SEED_VERSION = 1;
const SHARED_SEED_VERSION_KEY = "yore.shared-seed-version";
const SITE_SEED_VERSION = 3;
const SITE_SEED_VERSION_KEY = "yore.site-seed-version";
const STARTUP_SEED_VERSION = 5;
const STARTUP_SEED_VERSION_KEY = "yore.startup-seed-version";
const STICKIES_SEED_VERSION = 3;
const STICKIES_SEED_VERSION_KEY = "yore.stickies-seed-version";
const MUSIC_SEED_VERSION = 2;
const MUSIC_SEED_VERSION_KEY = "yore.music-seed-version";
const MOVIES_SEED_VERSION = 1;
const MOVIES_SEED_VERSION_KEY = "yore.movies-seed-version";
const DOCUMENTS_SEED_VERSION = 2;
const DOCUMENTS_SEED_VERSION_KEY = "yore.documents-seed-version";
const GAMES_SEED_VERSION = 1;
const GAMES_SEED_VERSION_KEY = "yore.games-seed-version";
const MADE_APPS_SEED_VERSION = 1;
const MADE_APPS_SEED_VERSION_KEY = "yore.made-apps-seed-version";
const TYPE_MIGRATION_VERSION = 2;
const TYPE_MIGRATION_VERSION_KEY = "yore.type-migration-version";

// Default icons for the desktop's main (top-right) section, in auto-flow
// order: Home, Neighbors, then Amp, Buzz, Butler, codebutler.com, GitHub.
// These are ALL standard VFS aliases (and one shortcut) under
// /Home/Desktop — fully ordinary desktop entries: visible when Filer
// browses Desktop, movable, deletable. Only Yore Computer (PC) and Trash
// stay hard-coded builtin DOM-only icons (see js/desktop/index.ts) — PC has
// no VFS folder identity of its own (it's the whole computer, "/"), and
// Trash is section-managed (owns the bottom band, can't be dragged/deleted).
// Explicit `icon` on each entry so they don't inherit from the resolved
// target (fragile: an app's category may move under /Apps).
//
// `kind: 'shortcut'` writes a .desktop-style record whose URL target
// pops out into the user's real browser via file-opener (not the
// internal Browser app).
// `ordinal` sets the default auto-flow order in the desktop's main
// section (no x/y — seeded icons are unplaced, so they flow into columns
// and wrap responsively; see js/desktop/section-layout.js). Dragging an
// icon gives it a saved x/y and pins it there.
const DESKTOP_ITEMS = [
  {
    kind: "alias",
    name: "Home",
    target: "/Home",
    icon: "px-home",
    ordinal: 0,
  },
  {
    kind: "alias",
    name: "Neighbors",
    target: "/Neighbors",
    icon: "px-building-community",
    ordinal: 1,
  },
  {
    kind: "alias",
    name: "Amp",
    target: "/Apps/Media/Amp.app",
    icon: "px-audio-waveform",
    ordinal: 2,
  },
  {
    kind: "alias",
    name: "Buzz",
    target: "/Apps/Internet/Buzz.app",
    icon: "px-buzz",
    ordinal: 3,
  },
  {
    kind: "alias",
    name: "Butler",
    target: "/Apps/Personal/Butler.app",
    icon: "px-robot",
    ordinal: 4,
  },
  {
    kind: "shortcut",
    name: "codebutler.com",
    target: "https://codebutler.com",
    icon: "px-globe",
    ordinal: 5,
  },
  {
    kind: "shortcut",
    name: "GitHub",
    target: "https://github.com/codebutler/pc",
    icon: "px-github",
    ordinal: 6,
  },
];

// Win98-style strip at the taskbar's bottom-left. Pins are regular
// aliases; js/taskbar/quick-launch.js sorts by `ordinal`.
const QUICKLAUNCH_PINS = [
  { name: "Surf", target: "/Apps/Internet/Surf.app", icon: "px-globe", ordinal: 100 },
  { name: "Text", target: "/Apps/Accessories/Text.app", icon: "px-file-text", ordinal: 200 },
  { name: "Calc", target: "/Apps/Accessories/Calc.app", icon: "px-calculator", ordinal: 300 },
  { name: "Terminal", target: "/Apps/System/Terminal.app", icon: "px-terminal", ordinal: 400 },
];

// Shortcuts dropped into /Home/Library/Startup — opened on every boot
// by startup.js via the standard file-opener. The `stickies:startup`
// URL-scheme target lets the app distinguish a boot-time launch from
// a normal user-driven launch (so it can self-quit when there are no
// stickies to display, instead of sitting idle in the process list).
const STARTUP_ITEMS = [
  { name: "Stickies", target: "stickies:startup", icon: "px-sticker" },
  { name: "Tips", target: "tips:startup", icon: "px-lightbulb" },
];
// Agents / Playwright skip launching these via `?welcome=0` (see
// js/boot-flags.ts). The aliases still get seeded so a real user
// (and `?welcome=1` under automation) still gets the first-boot chrome.

async function wipeFolder(folder: string) {
  const existing = await list(folder);
  for (const e of existing) {
    try {
      await remove(e.path!);
    } catch {
      /* keep going */
    }
  }
}

async function seedDesktop() {
  const stored = parseInt(readLocalStorage(DESKTOP_SEED_VERSION_KEY) || "0", 10);
  // Version match → user owns the desktop, even if they've emptied it.
  // Re-seeding when the desktop is empty would resurrect icons the
  // user deliberately moved to the trash.
  if (stored === DESKTOP_SEED_VERSION) return;
  await wipeFolder("/Home/Desktop");
  for (const item of DESKTOP_ITEMS) {
    const path = "/Home/Desktop/" + item.name;
    const meta = { ordinal: item.ordinal, icon: item.icon };
    if (item.kind === "shortcut") {
      await write(path, { type: "shortcut", target: item.target, ...meta });
    } else {
      await mkAlias(path, item.target, meta);
    }
  }
  try {
    writeLocalStorage(DESKTOP_SEED_VERSION_KEY, String(DESKTOP_SEED_VERSION));
  } catch {
    /* private mode — re-seed harmlessly each load */
  }
}

async function seedQuickLaunch() {
  const stored = parseInt(readLocalStorage(QUICKLAUNCH_SEED_VERSION_KEY) || "0", 10);
  if (stored === QUICKLAUNCH_SEED_VERSION) return;
  await wipeFolder("/Home/Library/Launcher");
  for (const p of QUICKLAUNCH_PINS) {
    await mkAlias("/Home/Library/Launcher/" + p.name, p.target, {
      ordinal: p.ordinal,
      icon: p.icon,
    });
  }
  try {
    writeLocalStorage(QUICKLAUNCH_SEED_VERSION_KEY, String(QUICKLAUNCH_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

async function seedStartup() {
  const stored = parseInt(readLocalStorage(STARTUP_SEED_VERSION_KEY) || "0", 10);
  if (stored === STARTUP_SEED_VERSION) return;
  await wipeFolder("/Home/Library/Startup");
  for (const item of STARTUP_ITEMS) {
    const path = "/Home/Library/Startup/" + item.name;
    await write(path, { type: "shortcut", target: item.target, icon: item.icon });
  }
  try {
    writeLocalStorage(STARTUP_SEED_VERSION_KEY, String(STARTUP_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// Drops a welcome sticky in /Home/Library/Stickies on first boot so
// `stickies:startup` has something to show (the startup shim self-quits
// when the dir is empty). Must run before seedStartup's shortcut fires
// at boot — seedSystemDefaults orders it accordingly. Empty bodies get
// hard-deleted via the × button, so the seed survives until the user
// either types into it or clicks ×.
async function seedStickies() {
  const stored = parseInt(readLocalStorage(STICKIES_SEED_VERSION_KEY) || "0", 10);
  if (stored === STICKIES_SEED_VERSION) return;
  try {
    // /Home/Library/Stickies is app-owned, so VFS init() doesn't create
    // it — the Stickies app mkdir's it on launch. But this seed runs at
    // boot, before that launch, so ensure the folder exists first (same
    // icon the app uses) or the write below ENOENTs on its parent.
    await mkdir("/Home/Library/Stickies", { icon: appFolderIcon("px-sticker") });
    await write("/Home/Library/Stickies/Welcome", {
      type: "note",
      creator: "stickies",
      body: `welcome to yore computer.

make yourself at home.

- @codebutler`,
      x: 80,
      y: 80,
      w: 260,
      h: 180,
    });
  } catch (err) {
    console.warn("[system-defaults] stickies seed failed:", err);
    return;
  }
  try {
    writeLocalStorage(STICKIES_SEED_VERSION_KEY, String(STICKIES_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// Pre-conversion Home/Neighbors were hard-coded builtin desktop icons —
// js/desktop/index.ts kept any user-dragged position for them in this
// localStorage blob, keyed by a builtin id (not a VFS path). Read-only
// here: we only ever consult it once, at the moment we create the new
// alias, and never touch the blob itself (a user's other saved positions —
// or the same value read by any code that predates this migration — must
// keep working unmodified).
const LEGACY_BUILTIN_POS_KEY = "yore.desktop-builtin-positions";
// Neighbors' builtin id was "network" before the Network → Neighbors
// rename; check both so a very old dragged position still carries over.
const LEGACY_BUILTIN_POS_IDS: Record<string, string[]> = {
  Home: ["home"],
  Neighbors: ["neighbors", "network"],
};

function legacyBuiltinPosition(name: string): { x: number; y: number } | null {
  let all: Record<string, { x?: number; y?: number }>;
  try {
    all = JSON.parse(readLocalStorage(LEGACY_BUILTIN_POS_KEY) || "{}") || {};
  } catch {
    return null;
  }
  for (const id of LEGACY_BUILTIN_POS_IDS[name] || []) {
    const pos = all[id];
    if (pos && typeof pos.x === "number" && typeof pos.y === "number") {
      return { x: pos.x, y: pos.y };
    }
  }
  return null;
}

// One-time additive backfill for an established profile: create Home and
// Neighbors as standard seeded aliases if they don't already exist,
// without touching anything else on the user's desktop (unlike a
// DESKTOP_SEED_VERSION bump, which wipes the whole folder). Safe to run
// every boot — after the version is stamped it's a no-op forever, so a
// user who later deletes one of these icons keeps it deleted.
//
// Position migration: a VFS desktop icon persists its dragged position as
// plain x/y fields on its own record (patched via vfsPatch — see
// js/desktop/index.ts's vfsEntryToSpec), not a separate positions store.
// So carrying over a pre-existing builtin position is just seeding x/y on
// the alias we're creating — "only if no position already saved" holds
// for free, since we only ever get here when the alias didn't exist yet.
async function backfillDesktopAliases() {
  const stored = parseInt(readLocalStorage(DESKTOP_ALIASES_BACKFILL_KEY) || "0", 10);
  if (stored >= DESKTOP_ALIASES_BACKFILL_VERSION) return;
  for (const item of DESKTOP_ITEMS) {
    if (!DESKTOP_ALIASES_BACKFILL_NAMES.includes(item.name)) continue;
    const path = "/Home/Desktop/" + item.name;
    if (await stat(path).catch(() => null)) continue;
    const meta: Record<string, unknown> = { ordinal: item.ordinal, icon: item.icon };
    const legacyPos = legacyBuiltinPosition(item.name);
    if (legacyPos) Object.assign(meta, legacyPos);
    try {
      await mkAlias(path, item.target, meta);
    } catch (err) {
      console.warn("[system-defaults] desktop aliases backfill failed:", path, err);
    }
  }
  try {
    writeLocalStorage(DESKTOP_ALIASES_BACKFILL_KEY, String(DESKTOP_ALIASES_BACKFILL_VERSION));
  } catch {
    /* private mode */
  }
}

// Reconcile seeded entries on every boot: if a seed item still exists
// at its seed path, patch icon/target to match the current seed (so an
// icon swap in DESKTOP_ITEMS propagates without a version bump and
// without wiping user-repositioned icons). Entries the user deleted or
// renamed don't exist at the seed path — those are left alone, so
// "moved to Trash" isn't resurrected. Position (x/y) is never touched.
async function reconcileDesktop() {
  for (const item of DESKTOP_ITEMS) {
    const path = "/Home/Desktop/" + item.name;
    const entry = await stat(path).catch(() => null);
    if (!entry) continue;
    const expectedType = item.kind === "shortcut" ? "shortcut" : "alias";
    if (entry.type !== expectedType) continue;
    const patches: Record<string, unknown> = {};
    if (entry.icon !== item.icon) patches.icon = item.icon;
    if (entry.target !== item.target) patches.target = item.target;
    // Also reconcile `ordinal`: the Home/Neighbors conversion renumbered
    // every seed item, so an already-seeded profile would otherwise keep
    // stale ordinals that collide with the backfilled aliases (Amp and
    // Home both 0), jumbling the auto-flow order. Ordinal is seed data,
    // never user data — a user-placed icon is pinned by its x/y instead.
    if (entry.ordinal !== item.ordinal) patches.ordinal = item.ordinal;
    if (Object.keys(patches).length === 0) continue;
    try {
      await patch(path, patches);
    } catch (err) {
      console.warn("[system-defaults] reconcile failed:", path, err);
    }
  }
}

// One-time seed for /Home/Shared. Drops a markdown welcome that
// doubles as a "the P2P share works" proof: peers browsing this host
// over /Neighbors/<hostname>/Shared see a tangible file that names the
// host they're connected to. Type 'webpage' with an inline `body` —
// Surf renders it (no static URL to fetch), and net-fs/host.js
// passes the body through on read. Frozen at seed time; if the user
// later renames their host the file keeps the original hostname (it's
// a snapshot, not a live identity card).
async function seedShared() {
  const stored = parseInt(readLocalStorage(SHARED_SEED_VERSION_KEY) || "0", 10);
  if (stored === SHARED_SEED_VERSION) return;
  let identity;
  try {
    identity = await getIdentity();
  } catch (err) {
    console.warn("[system-defaults] shared seed deferred — no identity:", err);
    return;
  }
  // Ensure the remote-relative default share is present on the identity
  // record. Fresh installs get it from the identity default; existing
  // users whose record was created before this seed (or who emptied
  // their share list) get it added back here. Users who explicitly want
  // to stop sharing can remove it again via the Sharing settings.
  try {
    const current = await getSharedPaths();
    if (!current.includes(DEFAULT_SHARED)) {
      await setSharedPaths([...current, DEFAULT_SHARED]);
    }
  } catch (err) {
    console.warn("[system-defaults] sharedPaths ensure failed:", err);
  }
  const hostname = identity.hostname || "unknown";
  const peerId = (identity.pubkey || "").slice(0, 8);
  const createdIso = new Date().toISOString();
  const title = "Hello from " + hostname;
  const path = "/Home/Shared/" + title + ".md";
  const body = `# ${title}

If you're a peer reading this from \`/Neighbors/${hostname}/Shared\`,
the P2P filesystem is working. Welcome!

Locally, \`/Home/Shared\` is where files live that you want other
peers to be able to see. Anything you drop here shows up to them
under \`/Neighbors/<your hostname>/Shared\`.

- **Host:** ${hostname}
- **Peer ID:** ${peerId}
- **Created:** ${createdIso}
`;
  try {
    await write(path, {
      type: "webpage",
      icon: "px-file-text",
      title,
      body,
    });
  } catch (err) {
    console.warn("[system-defaults] shared seed write failed:", err);
    return;
  }
  try {
    writeLocalStorage(SHARED_SEED_VERSION_KEY, String(SHARED_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// One-time seed for /Home/Site — the auto-created home page for the in-world
// web (served by net-web, browsed in Surf). Ships the classic CGI-era hit
// counter as a `<?wren ?>` block so server-side scripting + the Store sandbox
// work out of the box. One fixed site per machine — no name, no config.
async function seedSite() {
  const stored = parseInt(readLocalStorage(SITE_SEED_VERSION_KEY) || "0", 10);
  // Returning boots: Site already exists — heal Public so older profiles that
  // only ever got /Home/Site still have a deployable docroot.
  if (stored === SITE_SEED_VERSION) {
    try {
      await ensurePublicIndex();
    } catch (err) {
      console.warn("[system-defaults] public seed failed:", err);
    }
    return;
  }
  let hostname = "MY-COMPUTER";
  try {
    hostname = (await getIdentity()).hostname || hostname;
  } catch (err) {
    console.warn("[system-defaults] site seed deferred — no identity:", err);
    return;
  }
  const indexPath = SITE_ROOT + "/index.md";
  try {
    await mkdir(SITE_ROOT, { icon: appFolderIcon("px-globe") }).catch(() => {});
  } catch (err) {
    console.warn("[system-defaults] site mkdir failed:", err);
  }
  const body = `# Welcome to ${hostname}

You've reached my little corner of the in-world web. Thanks for surfing by!

<?wren
// Page logic up top: bump the counter, fold in any new guestbook signature,
// then expose the pieces the markup echoes inline below.
var n = (Store.get("hits") || 0) + 1
Store.set("hits", n)
var padded = n.toString
while (padded.count < 6) {
  padded = "0" + padded
}
var digits = ""
for (ch in padded) {
  digits = digits + "<span class=d>" + ch + "</span>"
}

var book = Store.get("guestbook") || ""
var entry = Req.post("entry")
if (entry != null && entry != "") {
  book = book + "- " + entry + "\\n"
  Store.set("guestbook", book)
}
var signatures = book == "" ? "_No signatures yet — be the first!_" : book
?>

<style>
.hit-counter { display: inline-flex; align-items: center; gap: 10px; margin: 6px 0 22px; font-family: 'VT323', 'Courier New', monospace; }
.hit-counter .label { font-size: 20px; letter-spacing: 0.12em; text-transform: uppercase; color: rgb(var(--c-fg) / 0.75); }
.hit-counter .screen { display: inline-flex; gap: 3px; padding: 5px; background: #000; border: 3px ridge #6f6f6f; box-shadow: inset 0 0 8px #000; }
.hit-counter .d { min-width: 18px; padding: 2px 5px; font-size: 30px; line-height: 1; font-weight: 700; text-align: center; color: #39ff14; background: #051405; border: 1px solid #0c2a0c; text-shadow: 0 0 7px #39ff14, 0 0 3px #39ff14; }
</style>
<div class="hit-counter"><span class="label">You are visitor</span><span class="screen"><?= digits ?></span></div>

## Guestbook

Leave a note — it's saved right here on this machine, and everyone who visits sees it.

<form method="post" class="guestbook-form">
  <input name="entry" placeholder="Sign the guestbook…" autocomplete="off" maxlength="140" required>
  <button type="submit">Sign</button>
</form>

<?= signatures ?>

---

*The counter and guestbook are real \`<?wren ?>\` scripts running on this
machine — reading and writing a sandboxed store. Served by Surf's built-in
web server.*
`;
  try {
    if (!(await stat(indexPath).catch(() => null))) {
      await write(indexPath, { type: "webpage", icon: "px-file-text", title: "Home", body });
    }
  } catch (err) {
    console.warn("[system-defaults] site index write failed:", err);
    return;
  }
  // Re-run after Site exists so Public can copy the authoring index.
  try {
    await ensurePublicIndex({ hostname });
  } catch (err) {
    console.warn("[system-defaults] public seed failed:", err);
  }
  try {
    writeLocalStorage(SITE_SEED_VERSION_KEY, String(SITE_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// Seed the curated music + movies libraries into userFS so /Home/Music
// and /Home/Movies are plain user folders. Idempotent and non-wiping:
// each manifest entry is written only if no record exists at its target
// path. User-dropped files alongside the seed are preserved on subsequent
// boots; user-deleted seed entries get re-added if the seed version is
// bumped (i.e. the dev shipped a refresh).
async function seedFromManifest({
  url,
  folder: _folder,
  versionKey,
  version,
  makeRecord,
}: {
  url: string;
  folder: string;
  versionKey: string;
  version: number;
  // Method syntax (bivariant) so each caller's typed row param assigns;
  // rows come straight from res.json().
  makeRecord(row: unknown): { path: string; record: Record<string, unknown> };
}) {
  const stored = parseInt(readLocalStorage(versionKey) || "0", 10);
  if (stored === version) return;
  let manifest;
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    manifest = await res.json();
  } catch (err) {
    console.warn("[system-defaults] manifest fetch failed:", url, err);
    return;
  }
  if (!Array.isArray(manifest)) return;
  for (const row of manifest) {
    const { path, record } = makeRecord(row);
    if (await stat(path).catch(() => null)) continue;
    try {
      await write(path, record);
    } catch (err) {
      console.warn("[system-defaults] seed write failed:", path, err);
    }
  }
  try {
    writeLocalStorage(versionKey, String(version));
  } catch {
    /* private mode */
  }
}

async function seedMusic() {
  // v1 seed records stored `file: 'foo.mid'` (no folder prefix), which
  // broke vfs.readBlob — `fetch('foo.mid')` resolves to the page root,
  // not music/. v2 records carry the full `music/foo.mid` path. Patch
  // any pre-v2 records in place so drag-out (and any future readBlob
  // caller) works without forcing the user to wipe their library.
  try {
    const entries = await list("/Home/Music").catch(() => []);
    for (const e of entries) {
      if (e.type !== "music" || typeof e.file !== "string") continue;
      if (e.file.startsWith("music/")) continue;
      await patch(e.path!, { file: "music/" + e.file });
    }
  } catch (err) {
    console.warn("[system-defaults] music file prefix migration failed:", err);
  }
  await seedFromManifest({
    url: "music/manifest.json",
    folder: "/Home/Music",
    versionKey: MUSIC_SEED_VERSION_KEY,
    version: MUSIC_SEED_VERSION,
    makeRecord: (row: { title: string; file?: unknown; artist?: unknown; duration?: unknown }) => {
      const name = row.title + ".mid";
      return {
        path: "/Home/Music/" + name,
        record: {
          type: "music",
          file: row.file,
          title: row.title,
          artist: row.artist,
          duration: row.duration ?? null,
        },
      };
    },
  });
}

async function seedMovies() {
  await seedFromManifest({
    url: "movies/manifest.json",
    folder: "/Home/Movies",
    versionKey: MOVIES_SEED_VERSION_KEY,
    version: MOVIES_SEED_VERSION,
    makeRecord: (row: { title: string; file?: unknown; credit?: unknown; format?: unknown }) => ({
      path: "/Home/Movies/" + row.title,
      record: {
        type: "movie",
        file: row.file,
        title: row.title,
        credit: row.credit ?? null,
        format: row.format || "asciimation",
      },
    }),
  });
}

// Seed starter documents into /Home/Documents from documents/manifest.json
// — same data-driven path as the Music and Movies libraries. File-backed:
// the bytes ship as static assets and are fetched on open via vfs.readBlob.
async function seedDocuments() {
  await seedFromManifest({
    url: "documents/manifest.json",
    folder: "/Home/Documents",
    versionKey: DOCUMENTS_SEED_VERSION_KEY,
    version: DOCUMENTS_SEED_VERSION,
    makeRecord: (row: { name: string; mime?: unknown; file?: unknown; icon?: unknown }) => ({
      path: "/Home/Documents/" + row.name,
      record: {
        type: "file",
        mime: row.mime || "application/pdf",
        kind: "doc",
        file: row.file,
        origName: row.name,
        icon: row.icon || "px-file-text",
      },
    }),
  });
}

// Seed the bundled homebrew ROM starter pack into /Home/Games from
// roms/manifest.json (provenance + licensing: roms/SOURCE.md). Two row
// kinds: "rom" (opens in Retro via file-opener's ROM ext routing) and
// "text" (the game's license/readme — Anguna's license requires the
// text to ship alongside the binary, so they're real files in the
// folder, not just repo paperwork).
async function seedGames() {
  await seedFromManifest({
    url: "roms/manifest.json",
    folder: "/Home/Games",
    versionKey: GAMES_SEED_VERSION_KEY,
    version: GAMES_SEED_VERSION,
    makeRecord: (row: {
      name: string;
      kind: string;
      file?: unknown;
      title?: unknown;
      author?: unknown;
    }) => ({
      path: "/Home/Games/" + row.name,
      record:
        row.kind === "text"
          ? {
              type: "file",
              mime: "text/plain",
              kind: "doc",
              file: row.file,
              origName: row.name,
              icon: "px-file-text",
            }
          : {
              type: "file",
              mime: "application/octet-stream",
              kind: "rom",
              file: row.file,
              origName: row.name,
              title: row.title,
              credit: row.author ?? null,
              icon: "px-gamepad",
            },
    }),
  });
}

// Apps made with Wrench (F10) that ship with a fresh install: real Start-menu
// apps that run straight into their forms with no IDE, proving Wrench builds
// real apps. Each is an ordinary made app in the Droplets folder — the same
// record Make App writes — so Uninstall (Move to Trash) and Open in Wrench
// work as for the user's own. They were made from no project of the user's,
// so Open in Wrench edits the app's own file. Seeded once per version: an
// uninstalled one stays uninstalled.
const SHIPPED_MADE_APPS = [
  { name: "Stopwatch", icon: "alarm-clock", file: "js/apps/wrench/samples/stopwatch.wrench" },
  { name: "Analog Clock", icon: "clock", file: "js/apps/wrench/samples/analog-clock.wrench" },
  { name: "Address Book", icon: "contact", file: "js/apps/wrench/samples/address-book.wrench" },
];

async function seedMadeApps() {
  const stored = parseInt(readLocalStorage(MADE_APPS_SEED_VERSION_KEY) || "0", 10);
  if (stored === MADE_APPS_SEED_VERSION) return;
  for (const dir of ["/Home/Library", "/Home/Library/Scripts", DROPLETS_DIR]) {
    if (!(await stat(dir).catch(() => null))) await mkdir(dir);
  }
  for (const app of SHIPPED_MADE_APPS) {
    const path = `${DROPLETS_DIR}/${app.name}.wrench`;
    if (await stat(path).catch(() => null)) continue;
    try {
      const res = await fetch(app.file);
      if (!res.ok) continue;
      const body = await res.text();
      await write(
        path,
        madeAppRecord({ body, stem: app.name, icon: app.icon, startMenu: true, sourceId: null }),
      );
    } catch (err) {
      console.warn("[system-defaults] made app seed failed:", app.name, err);
    }
  }
  try {
    writeLocalStorage(MADE_APPS_SEED_VERSION_KEY, String(MADE_APPS_SEED_VERSION));
  } catch {
    /* private mode */
  }
}

// Recursive walk under /Home, yielding every entry (files + folders).
async function* walkHome() {
  const stack = ["/Home"];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await list(dir);
    } catch {
      continue;
    }
    for (const e of entries) {
      yield e;
      if (e.type === "folder" && e.path) stack.push(e.path);
    }
  }
}

// One-shot rewrite of legacy file-record type codes (run in this order
// in a single walk — different `if` branches per current type, so no
// record is double-patched):
//   v1: type:'page' (Surf web-renderable doc) → type:'webpage'
//       (frees the 'page' name for the Page word-processor app).
//   v2: type:'doc' (legacy Doc app records, pre-Page rename) → type:'page'
//       + creator 'doc' → 'page'. Plus folder moves:
//         /Home/Library/Doc → /Home/Library/Page
//         /Home/Documents/Doc → /Home/Documents/Page
async function migrateTypes() {
  const stored = parseInt(readLocalStorage(TYPE_MIGRATION_VERSION_KEY) || "0", 10);
  if (stored >= TYPE_MIGRATION_VERSION) return;
  try {
    for await (const e of walkHome()) {
      if (e.type === "page") {
        try {
          await patch(e.path!, { type: "webpage" });
        } catch (err) {
          console.warn("[system-defaults] type migration patch failed:", e.path, err);
        }
      } else if (e.type === "doc") {
        const update: { type: string; creator?: string } = { type: "page" };
        if (e.creator === "doc") update.creator = "page";
        try {
          await patch(e.path!, update);
        } catch (err) {
          console.warn("[system-defaults] type migration patch failed:", e.path, err);
        }
      }
    }
  } catch (err) {
    console.warn("[system-defaults] type migration walk failed:", err);
  }
  for (const [legacy, modern] of [
    ["/Home/Library/Doc", "/Home/Library/Page"],
    ["/Home/Documents/Doc", "/Home/Documents/Page"],
  ]) {
    try {
      const src = await stat(legacy);
      if (!src) continue;
      // Clear out an empty placeholder folder the new Page app may have
      // already created at the destination (mkdir on first launch).
      const dstExisting = await stat(modern).catch(() => null);
      if (dstExisting) {
        const dstChildren = await list(modern).catch(() => []);
        if (dstChildren.length === 0) await remove(modern);
        else {
          console.warn(
            "[system-defaults] doc→page folder migration: non-empty",
            modern,
            "— skipping move of",
            legacy,
          );
          continue;
        }
      }
      await move(legacy, modern);
    } catch (err) {
      console.warn("[system-defaults] doc→page folder migration failed for", legacy, err);
    }
  }
  try {
    writeLocalStorage(TYPE_MIGRATION_VERSION_KEY, String(TYPE_MIGRATION_VERSION));
  } catch {
    /* private mode */
  }
}

// Rewrite user aliases/shortcuts that still point at a renamed app's old
// `.app` path (e.g. Display.app → Appearance.app). The static VFS also
// stats former labels as unlisted aliases, so pins keep launching even
// before this runs; this walk updates the stored target (and the alias
// filename when it still matches the old label) so Filer/Quick Launch
// show the current name. Fingerprinted on the rewrite set so a later
// rename re-runs without a manual version bump.
const APP_LABEL_ALIAS_MIGRATION_KEY = "yore.app-label-alias-migration";

function appLabelRewriteList() {
  const out = [];
  for (const [id, entry] of Object.entries(APPS)) {
    out.push(
      ...formerAppPathRewrites({
        id,
        label: entry.label,
        kind: entry.kind,
        category: entry.category || entry.kind,
        icon: entry.icon,
        formerLabels: entry.formerLabels,
      }),
    );
  }
  return out;
}

async function migrateRenamedAppAliases() {
  const rewrites = appLabelRewriteList();
  const fingerprint = rewrites
    .map((r) => r.from + ">" + r.to)
    .sort()
    .join("|");
  try {
    if (readLocalStorage(APP_LABEL_ALIAS_MIGRATION_KEY) === fingerprint) return;
  } catch {
    /* private mode — still try the walk */
  }
  if (rewrites.length) {
    const byFrom = new Map(rewrites.map((r) => [r.from, r]));
    try {
      for await (const e of walkHome()) {
        if ((e.type !== "alias" && e.type !== "shortcut") || !e.target || !e.path) continue;
        const hit = byFrom.get(e.target);
        if (!hit) continue;
        try {
          await patch(e.path, { target: hit.to });
        } catch (err) {
          console.warn("[system-defaults] app-alias target patch failed:", e.path, err);
          continue;
        }
        if (e.name !== hit.oldFile) continue;
        const slash = e.path.lastIndexOf("/");
        const parent = e.parent || (slash <= 0 ? "/" : e.path.slice(0, slash));
        const dest = parent + "/" + hit.newFile;
        try {
          if (!(await stat(dest))) await move(e.path, dest);
        } catch (err) {
          console.warn("[system-defaults] app-alias rename failed:", e.path, err);
        }
      }
    } catch (err) {
      console.warn("[system-defaults] app-alias migration walk failed:", err);
    }
  }
  try {
    writeLocalStorage(APP_LABEL_ALIAS_MIGRATION_KEY, fingerprint);
  } catch {
    /* private mode */
  }
}

// Run after initVFS() so the target folders exist. Idempotent and
// version-gated — safe to call on every boot.
export async function seedSystemDefaults() {
  await migrateTypes();
  await migrateRenamedAppAliases();
  await seedDesktop();
  await seedQuickLaunch();
  await seedStickies();
  await seedStartup();
  await seedShared();
  await seedSite();
  await seedMusic();
  await seedMovies();
  await seedDocuments();
  await seedGames();
  await seedMadeApps();
  await backfillDesktopAliases();
  await reconcileDesktop();
}
