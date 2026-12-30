import type { UiEnvironmentServices } from "../sdk/platform/ui-environment.ts";
type SeedAssets = UiEnvironmentServices["assets"];
// First-boot "what does a fresh install look like" policy. Owns the
// default desktop layout and Quick Launch pins — system-wide curation,
// not the responsibility of any single app. App-owned content (e.g.
// the Notes scratch welcome) lives in that app's own module.
//
// Each section is gated by its own version key. Bumping
// the version re-seeds on next boot: the existing folder is wiped, the
// new defaults are written. Within a stable version, user changes
// survive (a deliberately emptied desktop stays empty).

import type { LauncherRecord } from "./taskbar/quick-launch.ts";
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
  appDataFolder,
  folder,
  listMounts,
} from "../sdk/system/files.ts";
import { addSharedPath, getIdentity, getSharedPaths } from "../sdk/system/neighbors/identity.ts";
import { DEFAULT_SHARED } from "../sdk/system/neighbors/internal/protocol.ts";
import { siteRoot, publicRoot } from "../sdk/system/web/config.ts";
import { APPS, appPath } from "../sdk/system/apps.ts";
import { ensurePublicIndex } from "../sdk/system/web/internal/ensure-public.ts";
import { WELCOME_TO_YORENET_PATH } from "../sdk/system/web/internal/system-pages.ts";
import { formerAppPathRewrites } from "../sdk/system/apps/internal/native-file-entries.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";
import { seedWrenchLibraries } from "../apps/wrench/sample-files.ts";
// The `@libraries/` import root the seeded libraries are placed by.
import "../sdk/wren/import-roots.ts";
import { isRecord, propertyAt } from "../sdk/std/record.ts";
import { builtinPosition, parseBuiltinPositions } from "./desktop/builtin-positions.ts";
import { isUnknownArray } from "../sdk/std/array.ts";

// Bump when the default desktop layout changes shape (icons added,
// removed, repositioned) — this drives a full wipe-and-reseed of
// /Home/Desktop, so it's only for changes that should apply to a FRESH
// profile. Adding an item to an already-seeded (existing) profile without
// destroying whatever else the user has on their desktop goes through
// DESKTOP_ALIASES_BACKFILL_VERSION below instead.
const DESKTOP_SEED_VERSION = 24;
const DESKTOP_SEED_VERSION_KEY = "yore.desktop-seed-version";
// Add new default aliases to established desktops without resetting their
// layout. Each version names only its new aliases, so an earlier default
// that the user deleted stays deleted.
const DESKTOP_ALIASES_BACKFILL_VERSION = 3;
const DESKTOP_ALIASES_BACKFILL_KEY = "yore.desktop-aliases-backfill-version";
const DESKTOP_ALIASES_BACKFILL_NAMES = [
  { name: "Home", version: 1 },
  { name: "Neighbors", version: 1 },
  { name: "Wrench", version: 2 },
  { name: "Welcome to YoreNet", version: 3 },
];
const QUICKLAUNCH_SEED_VERSION = 11;
const QUICKLAUNCH_SEED_VERSION_KEY = "yore.quicklaunch-seed-version";
const SHARED_SEED_VERSION = 1;
const SHARED_SEED_VERSION_KEY = "yore.shared-seed-version";
const SITE_SEED_VERSION = 7;
const SITE_SEED_VERSION_KEY = "yore.site-seed-version";
const STARTUP_SEED_VERSION = 5;
const STARTUP_SEED_VERSION_KEY = "yore.startup-seed-version";
const BUZZ_STARTUP_MIGRATION_KEY = "yore.buzz-startup-migration-version";
const STICKIES_SEED_VERSION = 3;
const STICKIES_SEED_VERSION_KEY = "yore.stickies-seed-version";
const MUSIC_SEED_VERSION = 2;
const MUSIC_SEED_VERSION_KEY = "yore.music-seed-version";
const DOCUMENTS_SEED_VERSION = 3;
const DOCUMENTS_SEED_VERSION_KEY = "yore.documents-seed-version";
const GAMES_SEED_VERSION = 1;
const GAMES_SEED_VERSION_KEY = "yore.games-seed-version";
const TYPE_MIGRATION_VERSION = 2;
const TYPE_MIGRATION_VERSION_KEY = "yore.type-migration-version";

// Default icons for the desktop's main (top-right) section, in auto-flow
// order: Home, Neighbors, Welcome to YoreNet, Amp, Wrench, Butler,
// codebutler.com, GitHub. Welcome to YoreNet sits where Windows 95 put
// "The Microsoft Network": an alias to the system's own page,
// /System/Web/Welcome to YoreNet.html (sdk/system/web/internal/system-pages.ts).
// These are ALL standard VFS aliases (and two shortcuts) under
// /Home/Desktop — fully ordinary desktop entries: visible when Filer
// browses Desktop, movable, deletable. Only Yore Computer (PC) and Trash
// stay hard-coded builtin DOM-only icons (see shell/desktop/index.ts) — PC has
// no VFS folder identity of its own (it's the whole computer, "/"), and
// Trash is section-managed (owns the bottom band, can't be dragged/deleted).
// Explicit `icon` on each entry so they don't inherit from the resolved
// target (fragile: an app's category may move under /Apps).
//
// `kind: 'shortcut'` writes a .desktop-style record whose URL target
// file-opener hands to dispatchUrl, so a web address opens in Surf.
// `ordinal` sets the default auto-flow order in the desktop's main
// section (no x/y — seeded icons are unplaced, so they flow into columns
// and wrap responsively; see shell/desktop/section-layout.js). Dragging an
// icon gives it a saved x/y and pins it there.
// A function, not a table: the Home alias's target is the filesystem's home
// folder, known only once the filesystem is bound.
const desktopItems = () => [
  {
    kind: "alias",
    name: "Home",
    target: folder("home"),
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
    name: "Welcome to YoreNet",
    target: WELCOME_TO_YORENET_PATH,
    icon: "px-modem",
    ordinal: 2,
  },
  {
    kind: "alias",
    name: "Amp",
    target: "/Apps/Media/Amp.app",
    app: "amp",
    icon: "px-audio-waveform",
    ordinal: 3,
  },
  {
    kind: "alias",
    name: "Wrench",
    target: "/Apps/Studio/Wrench.app",
    app: "wrench",
    icon: "px-wrench",
    ordinal: 4,
  },
  {
    kind: "alias",
    name: "Butler",
    target: "/Apps/Personal/Butler.app",
    app: "butler",
    icon: "px-robot",
    ordinal: 5,
  },
  {
    kind: "shortcut",
    name: "codebutler.com",
    target: "https://codebutler.com",
    icon: "px-globe",
    ordinal: 6,
  },
  {
    kind: "shortcut",
    name: "GitHub",
    target: "https://github.com/codebutler/yore",
    icon: "px-github",
    ordinal: 7,
  },
];

// Win98-style strip at the taskbar's bottom-left. Pins are regular
// aliases; shell/taskbar/quick-launch.js sorts by `ordinal`.
const QUICKLAUNCH_PINS = [
  { name: "Surf", app: "surf", target: "/Apps/Internet/Surf.app", icon: "px-globe", ordinal: 100 },
  {
    name: "Text",
    app: "text",
    target: "/Apps/Accessories/Text.app",
    icon: "px-file-text",
    ordinal: 200,
  },
  {
    name: "Calc",
    app: "calc",
    target: "/Apps/Accessories/Calc.wap",
    icon: "px-calculator",
    ordinal: 300,
  },
  {
    name: "Terminal",
    app: "terminal",
    target: "/Apps/System/Terminal.app",
    icon: "px-terminal",
    ordinal: 400,
  },
];

// Shortcuts dropped into appDataFolder("startup") — opened on every boot
// by startup.js via the standard file-opener. The `stickies:startup`
// URL-scheme target lets the app distinguish a boot-time launch from
// a normal user-driven launch (so it can self-quit when there are no
// stickies to display, instead of sitting idle in the process list).
const STARTUP_ITEMS = [
  { name: "Buzz", target: "buzz:", icon: "px-buzz" },
  { name: "Stickies", target: "stickies:startup", icon: "px-sticker" },
  { name: "Tips", target: "tips:startup", icon: "px-lightbulb" },
];
// Agents / Playwright skip launching these via `?welcome=0` (see
// sdk/system/environment/internal/boot-flags.ts). The aliases still get seeded so a real user
// (and `?welcome=1` under automation) still gets the first-boot chrome.

function isManifestRow(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function entryPath(entry: { path?: string | null }): string {
  if (typeof entry.path !== "string") {
    throw new TypeError("System default migration requires a located file entry");
  }
  return entry.path;
}

async function wipeFolder(path: string) {
  const existing = await list(path);
  for (const e of existing) {
    try {
      await remove(entryPath(e));
    } catch {
      /* keep going */
    }
  }
}

async function seedDesktop(versions: SeedVersions) {
  const stored = parseInt(versions.get(DESKTOP_SEED_VERSION_KEY) || "0", 10);
  // Version match → user owns the desktop, even if they've emptied it.
  // Re-seeding when the desktop is empty would resurrect icons the
  // user deliberately moved to the trash.
  if (stored === DESKTOP_SEED_VERSION) return;
  const desktop = folder("desktop");
  await wipeFolder(desktop);
  for (const item of desktopItems()) {
    const path = desktop + "/" + item.name;
    const meta = {
      ordinal: item.ordinal,
      icon: { base: item.icon },
    };
    if (item.kind === "shortcut") {
      await write(path, { type: "shortcut", target: item.target, ...meta });
    } else {
      await mkAlias(path, item.target, meta);
    }
  }
  await versions.set(DESKTOP_SEED_VERSION_KEY, String(DESKTOP_SEED_VERSION));
}

async function seedQuickLaunch(versions: SeedVersions) {
  // Wap apps replaced native .app and earlier .wrap files. Repair old pin
  // targets in place so the user's order and other launcher choices survive.
  const launcher = appDataFolder("launcher");
  const pins = await list(launcher);
  for (const pin of pins) {
    if (pin.type !== "alias" || !pin.path) continue;
    const replacement = QUICKLAUNCH_PINS.find(
      (item) =>
        item.target.endsWith(".wap") &&
        (pin.target === item.target.replace(/\.wap$/, ".app") ||
          pin.target === item.target.replace(/\.wap$/, ".wrap")),
    );
    if (replacement) await patch(pin.path, { target: replacement.target });
  }
  const stored = parseInt(versions.get(QUICKLAUNCH_SEED_VERSION_KEY) || "0", 10);
  if (stored === QUICKLAUNCH_SEED_VERSION) return;
  await wipeFolder(launcher);
  for (const p of QUICKLAUNCH_PINS) {
    await mkAlias<LauncherRecord>(launcher + "/" + p.name, p.target, {
      ordinal: p.ordinal,
      icon: { base: p.icon },
    });
  }
  await versions.set(QUICKLAUNCH_SEED_VERSION_KEY, String(QUICKLAUNCH_SEED_VERSION));
}

async function seedStartup(versions: SeedVersions) {
  const stored = parseInt(versions.get(STARTUP_SEED_VERSION_KEY) || "0", 10);
  if (stored === STARTUP_SEED_VERSION) return;
  const startup = appDataFolder("startup");
  await wipeFolder(startup);
  for (const item of STARTUP_ITEMS) {
    const path = startup + "/" + item.name;
    await write(path, { type: "shortcut", target: item.target, icon: { base: item.icon } });
  }
  await versions.set(STARTUP_SEED_VERSION_KEY, String(STARTUP_SEED_VERSION));
}

// Move the shipped Buzz shortcut without resetting either user-owned folder.
// Run once so deleting the startup item (or adding a desktop alias) sticks.
async function migrateBuzzStartup(versions: SeedVersions) {
  if (versions.get(BUZZ_STARTUP_MIGRATION_KEY) === "1") return;
  const startupPath = appDataFolder("startup") + "/Buzz";
  if (!(await stat(startupPath))) {
    await write(startupPath, { type: "shortcut", target: "buzz:", icon: { base: "px-buzz" } });
  }
  const desktopPath = folder("desktop") + "/Buzz";
  const desktop = await stat(desktopPath);
  if (desktop?.type === "alias" && desktop.target === "/Apps/Internet/Buzz.app") {
    await remove(desktopPath);
  }
  await versions.set(BUZZ_STARTUP_MIGRATION_KEY, "1");
}

// Drops a welcome sticky in Stickies' data folder on first boot so
// `stickies:startup` has something to show (the startup shim self-quits
// when the dir is empty). Must run before seedStartup's shortcut fires
// at boot — seedSystemDefaults orders it accordingly. Empty bodies get
// hard-deleted via the × button, so the seed survives until the user
// either types into it or clicks ×.
async function seedStickies(versions: SeedVersions, keep = false) {
  const stored = parseInt(versions.get(STICKIES_SEED_VERSION_KEY) || "0", 10);
  if (stored === STICKIES_SEED_VERSION) return;
  try {
    // appDataFolder("stickies") is app-owned, so VFS init() doesn't create
    // it — the Stickies app mkdir's it on launch. But this seed runs at
    // boot, before that launch, so ensure the folder exists first (same
    // icon the app uses) or the write below ENOENTs on its parent.
    const stickies = appDataFolder("stickies");
    await mkdir(stickies, { icon: appFolderIcon("px-sticker") });
    if (!keep || !(await stat(stickies + "/Welcome")))
      await write(stickies + "/Welcome", {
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
  await versions.set(STICKIES_SEED_VERSION_KEY, String(STICKIES_SEED_VERSION));
}

// Pre-conversion Home/Neighbors were hard-coded builtin desktop icons —
// shell/desktop/index.ts kept any user-dragged position for them in this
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
  let all: Record<string, unknown>;
  try {
    all = parseBuiltinPositions(readLocalStorage(LEGACY_BUILTIN_POS_KEY) || "{}");
  } catch {
    return null;
  }
  for (const id of propertyAt(LEGACY_BUILTIN_POS_IDS, name) || []) {
    const pos = builtinPosition(propertyAt(all, id));
    if (pos) return pos;
  }
  return null;
}

// Add only aliases introduced since this profile's backfill version. A
// previously removed default is never recreated by a later version.
//
// Position migration: a VFS desktop icon persists its dragged position as
// plain x/y fields on its own record (patched via vfsPatch — see
// shell/desktop/index.ts's vfsEntryToSpec), not a separate positions store.
// So carrying over a pre-existing builtin position is just seeding x/y on
// the alias we're creating — "only if no position already saved" holds
// for free, since we only ever get here when the alias didn't exist yet.
async function backfillDesktopAliases(versions: SeedVersions) {
  const stored = parseInt(versions.get(DESKTOP_ALIASES_BACKFILL_KEY) || "0", 10);
  if (stored >= DESKTOP_ALIASES_BACKFILL_VERSION) return;
  for (const backfill of DESKTOP_ALIASES_BACKFILL_NAMES) {
    if (backfill.version <= stored) continue;
    const item = desktopItems().find((candidate) => candidate.name === backfill.name);
    if (!item) continue;
    const path = folder("desktop") + "/" + item.name;
    if (await stat(path).catch(() => null)) continue;
    const meta: Record<string, unknown> = { ordinal: item.ordinal, icon: { base: item.icon } };
    const legacyPos = legacyBuiltinPosition(item.name);
    if (legacyPos) Object.assign(meta, legacyPos);
    try {
      await mkAlias(path, item.target, meta);
    } catch (err) {
      console.warn("[system-defaults] desktop aliases backfill failed:", path, err);
    }
  }
  await versions.set(DESKTOP_ALIASES_BACKFILL_KEY, String(DESKTOP_ALIASES_BACKFILL_VERSION));
}

// Add this shortcut once to established desktops without resetting their
// layout. A later user deletion stays deleted.
// Reconcile seeded entries on every boot: if a seed item still exists
// at its seed path, patch icon/target to match the current seed (so an
// icon swap in desktopItems() propagates without a version bump and
// without wiping user-repositioned icons). Entries the user deleted or
// renamed don't exist at the seed path — those are left alone, so
// "moved to Trash" isn't resurrected. Position (x/y) is never touched.
async function reconcileDesktop() {
  const home = folder("home");
  for (const item of desktopItems()) {
    const path = folder("desktop") + "/" + item.name;
    const entry = await stat(path).catch(() => null);
    if (!entry) continue;
    const expectedType = item.kind === "shortcut" ? "shortcut" : "alias";
    if (entry.type !== expectedType) continue;
    const patches: Record<string, unknown> = {};
    if (item.target === home || item.target === "/Neighbors") {
      // Restore only the folder-wrapped default; keep a user's custom icon.
      if (entry.icon?.base === "px-folder" && entry.icon.inside === item.icon) {
        patches.icon = { base: item.icon };
      }
    } else if (entry.icon?.base !== item.icon || entry.icon.inside) {
      patches.icon = { base: item.icon };
    }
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
async function seedShared(versions: SeedVersions, repairLegacySharing: boolean, keep = false) {
  const stored = parseInt(versions.get(SHARED_SEED_VERSION_KEY) || "0", 10);
  if (stored === SHARED_SEED_VERSION) return;
  let identity;
  try {
    identity = await getIdentity();
  } catch (err) {
    console.warn("[system-defaults] shared seed deferred — no identity:", err);
    return;
  }
  // Browser identities are shared by both Homes. getIdentity() initializes
  // new identities and repairs missing share lists; a saved empty list is
  // an explicit choice, even on the first boot of the fallback Home. (With an
  // earlier seed it has been on the list: whoever took it off meant it.)
  if (repairLegacySharing && !stored) {
    try {
      const current = await getSharedPaths();
      if (!current.includes(DEFAULT_SHARED)) await addSharedPath(DEFAULT_SHARED);
    } catch (err) {
      console.warn("[system-defaults] sharedPaths ensure failed:", err);
    }
  }
  const hostname = identity.hostname || "unknown";
  const peerId = (identity.pubkey || "").slice(0, 8);
  const createdIso = new Date().toISOString();
  const title = "Hello from " + hostname;
  const shared = folder("shared");
  const path = shared + "/" + title + ".md";
  const body = `# ${title}

If you're a peer reading this from \`/Neighbors/${hostname}/Shared\`,
the P2P filesystem is working. Welcome!

Locally, \`${shared}\` is where files live that you want other
peers to be able to see. Anything you drop here shows up to them
under \`/Neighbors/<your hostname>/Shared\`.

- **Host:** ${hostname}
- **Peer ID:** ${peerId}
- **Created:** ${createdIso}
`;
  try {
    if (!keep || !(await stat(path)))
      await write(path, {
        type: "webpage",
        icon: { base: "px-file-text" },
        title,
        body,
      });
  } catch (err) {
    console.warn("[system-defaults] shared seed write failed:", err);
    return;
  }
  await versions.set(SHARED_SEED_VERSION_KEY, String(SHARED_SEED_VERSION));
}

// One-time seed for /Home/Site — the auto-created home page for the in-world
// web (served by net-web, browsed in Surf). Ships the classic CGI-era hit
// counter as a `<?wren ?>` block so server-side scripting + the Store sandbox
// work out of the box. One fixed site per machine — no name, no config.
async function seedSite(versions: SeedVersions) {
  const stored = parseInt(versions.get(SITE_SEED_VERSION_KEY) || "0", 10);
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
  const indexPath = siteRoot() + "/index.md";
  try {
    await mkdir(siteRoot(), { icon: appFolderIcon("px-globe") }).catch(() => {});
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
if (Req.signed && entry != null && entry != "" && !book.contains(Req.signature)) {
  book = book + "- **" + Req.markdown(Req.screenName) + "**: " + Req.markdown(entry) + "  \\n"
  book = book + "  Signed by \`" + Req.signer + "\` at \`" + Req.signedAt + "\` · \`" + Req.signature + "\`\\n"
  Store.set("guestbook", book)
  if (Req.proof != "") Store.set("proof-" + Req.signature, Req.proof)
}
var signatures = book == "" ? "_No signatures yet — be the first!_" : book
// Keep the saved proof intact, but show it only when a visitor hovers the badge.
for (line in book.split("\\n")) {
  if (!line.startsWith("  Signed by \`")) continue
  var proof = line.split("\`")
  if (proof.count != 7 || proof[2] != " at " || proof[4] != " · ") continue
  var badge = "  <span class=\\"guestbook-proof\\" tabindex=\\"0\\" aria-label=\\"Signature recorded; proof unavailable\\" data-key=\\"" + proof[1] + "\\" data-signature=\\"" + proof[5] + "\\" data-signed-at=\\"" + proof[3] + "\\">✍</span>"
  if (Store.get("proof-" + proof[5]) != null) {
    badge = "  <a class=\\"guestbook-proof\\" aria-label=\\"View signature\\" data-key=\\"" + proof[1] + "\\" data-signature=\\"" + proof[5] + "\\" data-signed-at=\\"" + proof[3] + "\\" href=\\"/.yore/proof/" + proof[5] + "\\" target=\\"_blank\\">✍</a>"
  }
  signatures = signatures.replace(line, badge)
}
?>

<style>
.hit-counter { display: inline-flex; align-items: center; gap: 10px; margin: 6px 0 22px; font-family: 'VT323', 'Courier New', monospace; }
.hit-counter .label { font-size: 20px; letter-spacing: 0.12em; text-transform: uppercase; color: rgb(var(--c-fg) / 0.75); }
.hit-counter .screen { display: inline-flex; gap: 3px; padding: 5px; background: #000; border: 3px ridge #6f6f6f; box-shadow: inset 0 0 8px #000; }
.hit-counter .d { min-width: 18px; padding: 2px 5px; font-size: 30px; line-height: 1; font-weight: 700; text-align: center; color: #39ff14; background: #051405; border: 1px solid #0c2a0c; text-shadow: 0 0 7px #39ff14, 0 0 3px #39ff14; }
.guestbook { margin: 8px 0 24px; border: 3px ridge rgb(var(--c-accent) / 0.65); background: var(--bg-window); color: rgb(var(--c-fg)); box-shadow: 5px 5px 0 rgb(var(--c-accent) / 0.25); font-family: 'Courier New', monospace; }
.guestbook-head { padding: 8px 12px; background: rgb(var(--c-accent) / 0.16); color: rgb(var(--c-accent)); border-bottom: 3px double rgb(var(--c-accent) / 0.55); }
.guestbook-head h2 { margin: 0; color: inherit; font-family: 'Courier New', monospace; font-size: 22px; letter-spacing: 0; }
.guestbook-head small { display: block; margin-top: 2px; color: rgb(var(--c-fg) / 0.75); font-size: 11px; }
.guestbook-body { padding: 14px 16px 18px; }
.guestbook-body p { margin: 0 0 14px; font-size: 13px; line-height: 1.45; }
.guestbook-form { display: flex; align-items: end; gap: 10px; flex-wrap: wrap; margin: 0; }
.guestbook-form label { display: block; flex: 1 1 250px; font-size: 12px; font-weight: bold; }
.guestbook-form input { display: block; box-sizing: border-box; width: 100%; margin-top: 5px; padding: 8px; border: 2px inset rgb(var(--c-accent) / 0.5); border-radius: 0; background: var(--bg-input); color: rgb(var(--c-fg)); font: 14px 'Courier New', monospace; }
.guestbook-form button { padding: 8px 14px; border: 2px outset rgb(var(--c-accent) / 0.55); border-radius: 0; background: var(--bg-button); color: rgb(var(--c-accent)); font: bold 13px 'Courier New', monospace; cursor: pointer; }
.guestbook-form button:active { border-style: inset; }
.guestbook-form input:focus-visible, .guestbook-form button:focus-visible { outline: 2px dotted rgb(var(--c-accent)); outline-offset: 2px; }
.guestbook-entries { padding: 7px 15px; border: 2px inset rgb(var(--c-accent) / 0.5); border-bottom: 0; background: rgb(var(--c-accent) / 0.12); color: rgb(var(--c-accent)); font: bold 14px 'Courier New', monospace; }
.guestbook-entries + ul, .guestbook-entries + p { margin: 0 0 20px; padding: 12px 15px 14px 36px; border: 2px inset rgb(var(--c-accent) / 0.5); border-top: 1px dashed rgb(var(--c-accent) / 0.5); background: var(--bg-input); color: rgb(var(--c-fg)); font: 13px 'Courier New', monospace; overflow-wrap: anywhere; }
.guestbook-entries + p { padding-left: 15px; }
.guestbook-entries + ul li { margin: 0 0 5px; }
.guestbook-proof { position: relative; display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 20px; border: 1px solid rgb(var(--c-accent) / 0.55); color: rgb(var(--c-accent)); background: var(--bg-window); font-size: 15px; line-height: 1; text-decoration: none; cursor: pointer; }
.guestbook-proof:not(a) { cursor: help; opacity: 0.65; }
.guestbook-proof:focus-visible { outline: 2px dotted rgb(var(--c-accent)); outline-offset: 2px; }
.guestbook-proof:is(:hover, :focus-visible)::after { content: "Public key: " attr(data-key) "\\A Signature: " attr(data-signature) "\\A Signed at: " attr(data-signed-at); position: absolute; z-index: 1; top: 100%; left: 0; width: 320px; max-width: 70vw; padding: 8px; border: 2px solid rgb(var(--c-accent)); background: var(--bg-window); color: rgb(var(--c-fg)); white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; text-decoration: none; box-shadow: 3px 3px 0 rgb(var(--c-accent) / 0.25); }
</style>
<div class="hit-counter"><span class="label">You are visitor</span><span class="screen"><?= digits ?></span></div>

<section class="guestbook" aria-labelledby="guestbook-title">
  <div class="guestbook-head">
    <h2 id="guestbook-title">✎ Guestbook</h2>
    <small>YOU WERE HERE · LEAVE YOUR MARK</small>
  </div>
  <div class="guestbook-body">
    <p>Leave a note — your signed message is saved here. Hover over its signature to see the key.</p>
    <form method="post" class="guestbook-form">
      <label for="guestbook-entry">Your message
        <input id="guestbook-entry" name="entry" placeholder="Greetings from the web…" autocomplete="off" maxlength="140" required>
      </label>
      <button type="submit">✎ Sign book</button>
    </form>
  </div>
</section>

<div class="guestbook-entries">Messages from the visitors</div>

<?= signatures ?>

---

*The counter and guestbook are real \`<?wren ?>\` scripts running on this
machine — reading and writing a sandboxed store. Served by Surf's built-in
web server.*
`;
  // Upgrade the starter guestbook in both the editable and published copy
  // without replacing any other page edits or the entries in its Store.
  const newScript = body
    .slice(body.indexOf("if (Req.signed"), body.indexOf("var signatures"))
    .trimEnd();
  const newDisplay = body.slice(body.indexOf("var signatures"), body.indexOf("?>")).trimEnd();
  for (const path of [indexPath, publicRoot() + "/index.md"]) {
    const existing = await stat(path).catch(() => null);
    if (
      !existing ||
      typeof existing.body !== "string" ||
      !existing.body.includes('var book = Store.get("guestbook") || ""') ||
      !existing.body.includes(
        'var signatures = book == "" ? "_No signatures yet — be the first!_" : book',
      )
    )
      continue;
    const upgraded = existing.body
      .replace(/if \((?:Req\.signed && )?entry != null && entry != ""[\s\S]*?\n\}/, newScript)
      .replace(
        'var signatures = book == "" ? "_No signatures yet — be the first!_" : book',
        newDisplay,
      )
      .replace(
        "Leave a note — it's saved right here on this machine, and everyone who visits sees it.",
        "Leave a note — your signed message is saved here. Hover over its signature to see the key.",
      )
      .replace(
        /Leave a note — your screen name and signature are saved here for everyone to verify\.(?: Hover over “Signed” to see the key\.)*(?=<\/p>)/,
        "Leave a note — your signed message is saved here. Hover over its signature to see the key.",
      )
      .replace(/\.guestbook-proof[^\n]*\n/g, "")
      .replace(
        ".guestbook-entries + ul li { margin: 0 0 5px; }",
        body
          .slice(body.indexOf(".guestbook-entries + ul li {"), body.indexOf("</style>"))
          .trimEnd(),
      );
    if (upgraded !== existing.body) await patch(path, { body: upgraded });
  }
  try {
    if (!(await stat(indexPath).catch(() => null))) {
      await write(indexPath, {
        type: "webpage",
        icon: { base: "px-file-text" },
        title: "Home",
        body,
      });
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
  await versions.set(SITE_SEED_VERSION_KEY, String(SITE_SEED_VERSION));
}

// Seed the curated music library into userFS so /Home/Music is a plain user
// folder. Idempotent and non-wiping:
// each manifest entry is written only if no record exists at its target
// path. User-dropped files alongside the seed are preserved on subsequent
// boots; user-deleted seed entries get re-added if the seed version is
// bumped (i.e. the dev shipped a refresh).
async function seedFromManifest(
  versions: SeedVersions,
  {
    assets,
    url,
    folder: _folder,
    versionKey,
    version,
    makeRecord,
    copies = false,
  }: {
    assets: SeedAssets;
    url: string;
    folder: string;
    versionKey: string;
    version: number;
    // Rows are admitted at the bundled manifest boundary before construction.
    makeRecord(
      this: void,
      row: Record<string, unknown>,
    ): { path: string; record: Record<string, unknown> };
    /** Each file holds its own bytes, for a home other programs read too; a
     *  record that names an asset (`file:`) is only Yore's. */
    copies?: boolean;
  },
) {
  const stored = parseInt(versions.get(versionKey) || "0", 10);
  if (stored === version) return;
  let manifest: unknown;
  try {
    const bytes = await assets.read(url);
    manifest = JSON.parse(new TextDecoder().decode(bytes));
  } catch (err) {
    console.warn("[system-defaults] manifest read failed:", url, err);
    return;
  }
  if (!isUnknownArray(manifest)) return;
  let whole = true;
  for (const row of manifest) {
    if (!isManifestRow(row)) {
      throw new TypeError("System default manifest requires object rows");
    }
    const { path, record } = makeRecord(row);
    if (await stat(path).catch(() => null)) continue;
    try {
      if (!copies) await write(path, record);
      else {
        const { file, ...rest } = record;
        if (typeof file !== "string") throw new TypeError("A seeded file requires its asset");
        const bytes = await assets.read(file);
        const copied: Record<string, unknown> = { ...rest, blob: new Blob([bytes.slice()]) };
        await write(path, copied);
      }
    } catch (err) {
      whole = false;
      console.warn("[system-defaults] seed write failed:", path, err);
    }
  }
  // Copying can fail for want of room: what is missing is tried again.
  if (whole || !copies) await versions.set(versionKey, String(version));
}

async function seedMusic(assets: SeedAssets, versions: SeedVersions, copies = false) {
  // v1 seed records stored `file: 'foo.mid'` (no folder prefix), which
  // broke vfs.readBlob — `fetch('foo.mid')` resolves to the page root,
  // not music/. v2 records carry the full `music/foo.mid` path. Patch
  // any pre-v2 records in place so drag-out (and any future readBlob
  // caller) works without forcing the user to wipe their library.
  try {
    const entries = await list(folder("music")).catch(() => []);
    for (const e of entries) {
      if (e.type !== "music" || typeof e.file !== "string") continue;
      if (e.file.startsWith("music/")) continue;
      await patch(entryPath(e), { file: "music/" + e.file });
    }
  } catch (err) {
    console.warn("[system-defaults] music file prefix migration failed:", err);
  }
  await seedFromManifest(versions, {
    assets,
    url: "music/manifest.json",
    folder: folder("music"),
    versionKey: MUSIC_SEED_VERSION_KEY,
    version: MUSIC_SEED_VERSION,
    copies,
    makeRecord: (row) => {
      if (typeof row.title !== "string") throw new TypeError("Music manifest requires a title");
      const name = row.title + ".mid";
      return {
        path: folder("music") + "/" + name,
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

// Seed starter documents into the Documents folder from documents/manifest.json
// — same data-driven path as the Music library. File-backed:
// the bytes ship as static assets and are fetched on open via vfs.readBlob.
async function seedDocuments(assets: SeedAssets, versions: SeedVersions, copies = false) {
  await seedFromManifest(versions, {
    assets,
    url: "documents/manifest.json",
    folder: folder("documents"),
    versionKey: DOCUMENTS_SEED_VERSION_KEY,
    version: DOCUMENTS_SEED_VERSION,
    copies,
    makeRecord: (row) => {
      if (typeof row.name !== "string") throw new TypeError("Document manifest requires a name");
      return {
        path: folder("documents") + "/" + row.name,
        record: {
          type: "file",
          mime: row.mime || "application/pdf",
          kind: "doc",
          file: row.file,
          origName: row.name,
          icon: row.icon || "px-file-text",
        },
      };
    },
  });
}

// Seed the bundled homebrew ROM starter pack into /Home/Games from
// roms/manifest.json (provenance + licensing: roms/SOURCE.md). Two row
// kinds: "rom" (creator "retro", so it opens in Retro) and "text" (the
// game's license/readme — Anguna's license requires the text to ship
// alongside the binary, so they're real files in the folder, not just
// repo paperwork).
//
// A ROM's extension alone is not enough to route it: Text also claims
// `.md` (Markdown) and is registered first, so the Mega Drive game
// "Bottled.md" opened as a 3 MB Markdown document and froze the desktop.
// The seed knows each row is a ROM, so it says so with a creator, which
// the file opener honours before any extension.
async function seedGames(assets: SeedAssets, versions: SeedVersions, copies = false) {
  // Records seeded before the creator existed: patch them in place
  // (seedFromManifest never rewrites a record that already exists).
  try {
    const entries = await list(folder("games")).catch(() => []);
    for (const e of entries) {
      if (e.type !== "file" || e.kind !== "rom" || e.creator) continue;
      await patch(entryPath(e), { creator: "retro" });
    }
  } catch (err) {
    console.warn("[system-defaults] ROM creator migration failed:", err);
  }
  await seedFromManifest(versions, {
    assets,
    url: "roms/manifest.json",
    folder: folder("games"),
    versionKey: GAMES_SEED_VERSION_KEY,
    version: GAMES_SEED_VERSION,
    copies,
    makeRecord: (row) => {
      if (typeof row.name !== "string") throw new TypeError("Game manifest requires a name");
      // Only Yore's own records say that a `.md` is a Mega Drive game.
      const name = copies && row.kind === "rom" ? row.name.replace(/\.md$/, ".gen") : row.name;
      return {
        path: folder("games") + "/" + name,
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
                creator: "retro",
                file: row.file,
                origName: row.name,
                title: row.title,
                credit: row.author ?? null,
                icon: "px-gamepad",
              },
      };
    },
  });
}

// Recursive walk under the home folder, yielding every entry (files + folders).
async function* walkHome() {
  const stack = [folder("home")];
  while (stack.length) {
    const dir = stack.pop();
    if (dir === undefined) break;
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
//       + creator 'doc' → 'page'. (The old Doc → Page folder moves are gone:
//       drafts now live in each app's data folder, and there is no migration.)
async function migrateTypes(versions: SeedVersions) {
  const stored = parseInt(versions.get(TYPE_MIGRATION_VERSION_KEY) || "0", 10);
  if (stored >= TYPE_MIGRATION_VERSION) return;
  try {
    for await (const e of walkHome()) {
      if (e.type === "page") {
        try {
          await patch(entryPath(e), { type: "webpage" });
        } catch (err) {
          console.warn("[system-defaults] type migration patch failed:", e.path, err);
        }
      } else if (e.type === "doc") {
        const update: { type: string; creator?: string } = { type: "page" };
        if (e.creator === "doc") update.creator = "page";
        try {
          await patch(entryPath(e), update);
        } catch (err) {
          console.warn("[system-defaults] type migration patch failed:", e.path, err);
        }
      }
    }
  } catch (err) {
    console.warn("[system-defaults] type migration walk failed:", err);
  }
  await versions.set(TYPE_MIGRATION_VERSION_KEY, String(TYPE_MIGRATION_VERSION));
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

async function migrateRenamedAppAliases(versions: SeedVersions) {
  const rewrites = appLabelRewriteList();
  const fingerprint = rewrites
    .map((r) => r.from + ">" + r.to)
    .sort()
    .join("|");
  try {
    if (versions.get(APP_LABEL_ALIAS_MIGRATION_KEY) === fingerprint) return;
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
  await versions.set(APP_LABEL_ALIAS_MIGRATION_KEY, fingerprint);
}

/** Whose the home folder's contents are. `kept`: the user's own (a Linux home):
 *  what a new home has is added to it once, as files any program can open, and
 *  nothing in it is replaced or removed. */
export type HomeSeedScope = "legacy" | "existing-tree" | "new-tree" | "kept";
interface SeedVersions {
  get(key: string): string | null;
  set(key: string, version: string): void | Promise<void>;
}

const localSeedVersions: SeedVersions = {
  get: readLocalStorage,
  set(key, version) {
    writeLocalStorage(key, version);
  },
};

async function homeSeedVersions(scope: Exclude<HomeSeedScope, "kept">): Promise<SeedVersions> {
  if (scope === "legacy") return localSeedVersions;
  const home = folder("home");
  const record = await stat(home);
  if (!record) throw new Error("Missing Home during startup");
  const values = new Map<string, string>();
  const save = () => patch(home, { type: "folder", seedVersions: Object.fromEntries(values) });
  if (record.seedVersions === undefined) {
    // The opt-in tree already belonged to its user before this release.
    // Historical localStorage versions can describe the other Home. Treat
    // the seeds shipped at cutover as complete so missing or stale flags
    // cannot wipe the desktop/pins/startup or resurrect deleted samples.
    // Keep these historical versions fixed when future seeds are introduced.
    if (scope === "existing-tree") {
      for (const [key, version] of Object.entries({
        [DESKTOP_SEED_VERSION_KEY]: 24,
        [DESKTOP_ALIASES_BACKFILL_KEY]: 3,
        [QUICKLAUNCH_SEED_VERSION_KEY]: 11,
        [SHARED_SEED_VERSION_KEY]: 1,
        [SITE_SEED_VERSION_KEY]: 7,
        [STARTUP_SEED_VERSION_KEY]: 5,
        [BUZZ_STARTUP_MIGRATION_KEY]: 1,
        [STICKIES_SEED_VERSION_KEY]: 3,
        [MUSIC_SEED_VERSION_KEY]: 2,
        [DOCUMENTS_SEED_VERSION_KEY]: 3,
        [GAMES_SEED_VERSION_KEY]: 1,
        // Current Page documents already use the post-migration type codes.
        [TYPE_MIGRATION_VERSION_KEY]: 2,
      }))
        values.set(key, String(version));
      const aliases = readLocalStorage(APP_LABEL_ALIAS_MIGRATION_KEY);
      if (aliases !== null) values.set(APP_LABEL_ALIAS_MIGRATION_KEY, aliases);
    }
    await save();
  } else {
    if (!isRecord(record.seedVersions)) throw new Error("Invalid Home seed versions");
    for (const [key, value] of Object.entries(record.seedVersions)) {
      if (typeof value !== "string") throw new Error("Invalid Home seed version for " + key);
      values.set(key, value);
    }
  }
  return {
    get: (key) => values.get(key) ?? null,
    async set(key, value) {
      values.set(key, value);
      await save();
    },
  };
}

const KEPT_SHORTCUTS_KEY = "yore.kept-shortcuts";

/** Adds the shortcuts a new desktop has to one that is the user's: links to its
 *  own programs and folders, and files of web addresses. Each is given once, so
 *  one that was deleted stays so, and one whose program or folder is not there
 *  yet comes when it is. */
async function addShortcuts(versions: SeedVersions, appFile: AppFile) {
  const given = new Set((versions.get(KEPT_SHORTCUTS_KEY) ?? "").split("\n").filter(Boolean));
  const neighbors = listMounts().find((mount) => mount.backend === "neighbors")?.path;
  const add = async (
    into: string,
    item: { name: string; target: string; icon: string; app?: string; ordinal?: number },
  ) => {
    const path = `${into}/${item.name}`;
    if (given.has(path)) return;
    const web = !item.app && !item.target.startsWith("/");
    const target = item.app
      ? appFile(item.app)
      : item.target === "/Neighbors"
        ? neighbors
        : item.target;
    if (!target || (!web && !(await stat(target)))) return;
    await mkdir(into);
    const taken = (await list(into)).some((each) => (each.label ?? each.name) === item.name);
    const meta = { icon: { base: item.icon }, ordinal: item.ordinal };
    if (!taken && web) {
      const made = await write(path, { type: "shortcut", target, ...meta });
      if (made.path) await patch(made.path, meta);
    } else if (!taken) await mkAlias(path, target, meta);
    given.add(path);
    await versions.set(KEPT_SHORTCUTS_KEY, [...given].join("\n"));
  };
  const desktop = folder("desktop");
  if (desktop !== folder("home")) for (const item of desktopItems()) await add(desktop, item);
  for (const pin of QUICKLAUNCH_PINS) await add(appDataFolder("launcher"), pin);
  for (const item of STARTUP_ITEMS) await add(appDataFolder("startup"), item);
}

/** The file of an installed app, or null. */
type AppFile = (id: string) => string | null;

/** Adds what a new home has to one that is the user's. */
async function addToKeptHome(assets: SeedAssets, appFile: AppFile) {
  const versions = localSeedVersions;
  const step = async (name: string, add: () => Promise<void>) => {
    try {
      await add();
    } catch (err) {
      console.warn(`[system-defaults] ${name} were not added:`, err);
    }
  };
  // One the user turned off is the home folder itself (user-dirs.dirs).
  const into = async (path: string, add: () => Promise<void>) => {
    if (path === folder("home")) return;
    await mkdir(path);
    await add();
  };
  await step("Wrench's libraries", () => seedWrenchLibraries(assets));
  await step("the music", () => into(folder("music"), () => seedMusic(assets, versions, true)));
  await step("the documents", () =>
    into(folder("documents"), () => seedDocuments(assets, versions, true)),
  );
  await step("the games", () => into(folder("games"), () => seedGames(assets, versions, true)));
  await step("the sticky notes", () => seedStickies(versions, true));
  await step("the shared files", () =>
    into(folder("shared"), () => seedShared(versions, false, true)),
  );
  await step("the site's pages", () => seedSite(versions));
  await step("the shortcuts", () => addShortcuts(versions, appFile));
}

// Run after initVFS() so the target folders exist. Idempotent and
// version-gated — safe to call on every boot.
export async function seedSystemDefaults(
  assets: SeedAssets,
  scope?: HomeSeedScope,
  appFile: AppFile = appPath,
) {
  if (scope === "kept") {
    await addToKeptHome(assets, appFile);
    return;
  }
  const versions = await homeSeedVersions(scope ?? "legacy");
  await migrateTypes(versions);
  await migrateRenamedAppAliases(versions);
  try {
    await seedWrenchLibraries(assets);
  } catch (err) {
    console.warn("[system-defaults] Wrench libraries seed failed:", err);
  }
  const oldExamplesPath = folder("desktop") + "/Wrench Examples";
  const oldExamples = await stat(oldExamplesPath);
  if (
    oldExamples?.type === "alias" &&
    oldExamples.target === folder("documents") + "/Wrench/Examples"
  )
    await remove(oldExamplesPath);
  await seedDesktop(versions);
  await seedQuickLaunch(versions);
  await seedStickies(versions);
  await seedStartup(versions);
  await migrateBuzzStartup(versions);
  await seedShared(versions, scope === undefined);
  await seedSite(versions);
  await seedMusic(assets, versions);
  await seedDocuments(assets, versions);
  await seedGames(assets, versions);
  await backfillDesktopAliases(versions);
  await reconcileDesktop();
}
