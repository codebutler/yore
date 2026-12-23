// Pure droplet helpers — naming, id mapping, and handler detection for
// droplets: a file in the Droplets folder (droplet-folder.ts) that the registry
// surfaces as a launchable pseudo-app — see issue #60 and
// docs/cross-app-scripting.md §17. A droplet is a Wren script (`.wren`) or a
// Wrench project (`.wrench`, written by Wrench's Make App, F10); both take
// the same registration path, Start-menu/Filer story and removal path.
//
// LEAF MODULE: no vfs/registry/DOM imports, so it loads headless under
// `bun test`. The runtime side (registration, VM, console window) lives
// in sdk/wren/droplets.js.

import { dropletOfFile, isSavedDroplet } from "./droplet-files.ts";
import type { FileActionSpec, OpenerMatcher } from "../../files/internal/file-handlers.ts";
import type { AppCredit } from "../../apps.ts";
import { CREDITS } from "../../apps/credits.ts";
import { pascalCaseLabel } from "../dictionary.ts";

export const DROPLET_ID_PREFIX = "droplet:";

export type DropletKind = "wren" | "wrench";

// "AutoOrganize.wren" → "AutoOrganize", "Stopwatch.wrench" → "Stopwatch".
// Other names pass through unchanged (callers filter with dropletKind).
export function dropletStem(name: unknown) {
  // Script metadata accepts foreign values using its original native string conversion.
  // oxlint-disable-next-line typescript/no-base-to-string
  const base = String(name || "");
  const lower = base.toLowerCase();
  if (lower.endsWith(".wrench")) return base.slice(0, -7);
  if (lower.endsWith(".wren")) return base.slice(0, -5);
  return base;
}

/** Which kind of droplet a Droplets-folder entry is, or null for anything
 *  else (a folder, a note). */
export function dropletKind(entry: { type?: string; name?: string } | null): DropletKind | null {
  if (!entry) return null;
  const name = (entry.name || "").toLowerCase();
  if (entry.type === "wrench" || name.endsWith(".wrench")) return "wrench";
  if (entry.type === "wren" || name.endsWith(".wren")) return "wren";
  return null;
}

/** Whether an entry is a Wren script Run can start. The Run menu and the
 *  runner both ask here; a made app (by its type or its name) is not one. */
export function isWrenScript(entry: { type?: string; name?: string } | null): boolean {
  return entry?.type === "wren" && dropletKind(entry) === "wren";
}

// Registry id for a droplet. The colon can't collide with regular app
// ids (manifest ids are bare words) and never matches a URL scheme
// (RFC 3986 schemes can't contain ":"), so the implicit scheme claim in
// url-schemes.js is inert for these ids.
export function dropletIdForStem(stem: string) {
  return DROPLET_ID_PREFIX + stem;
}

export function isDropletId(id: string) {
  return typeof id === "string" && id.startsWith(DROPLET_ID_PREFIX);
}

// True for a VFS entry that should ROUTE to the droplet runner on
// open/drop: either the registry's synthesized .app entry for a droplet,
// or the droplet's own file, in the Droplets folder and stamped by Scribe's
// "Save as Droplet" or Wrench's "Make App". Every other script or project is
// an ordinary file (double-click opens the editor, and it takes no drops): a
// plain one inside the Droplets dir, a copy of a droplet elsewhere, one in
// Neighbors or on a drive whatever its record says (droplet-files.ts).
interface DropletEntry {
  id?: unknown;
  path?: string | null;
  type?: string;
  label?: string;
  name?: string;
  appId?: string;
  creator?: string;
}

export function isDropletEntry(entry: DropletEntry) {
  return dropletIdForEntry(entry) !== null;
}

// The droplet id an entry routes to, or null.
export function dropletIdForEntry(entry: DropletEntry | null | undefined) {
  // What a neighbor's record says of itself is the neighbor's word.
  if (!entry || entry.path?.startsWith("/Neighbors/")) return null;
  if (entry.appId && isDropletId(entry.appId))
    return isSavedDroplet(entry.appId) ? entry.appId : null;
  return dropletOfFile(entry);
}

/** Whether a script's or project's `creator` names a droplet, which says
 *  nothing of what opens it: `dropletOfFile` does. (Another kind of file may
 *  name the droplet that made it, which opens it.) */
export function hasDropletStamp(entry: {
  type?: string;
  name?: string;
  creator?: unknown;
}): boolean {
  return (
    typeof entry.creator === "string" && isDropletId(entry.creator) && dropletKind(entry) !== null
  );
}

// ── Registration ─────────────────────────────────────────────────────

/** Whether a Droplets-folder entry registers as a droplet. Every Wren script
 *  does (Scribe's behaviour since #60). A Wrench project does only once Make
 *  App stamped it: a plain project saved into the folder stays a document. */
export function isRegistrableDroplet(entry: { type?: string; name?: string; creator?: unknown }) {
  const kind = dropletKind(entry);
  if (kind === "wren") return true;
  return kind === "wrench" && typeof entry.creator === "string" && isDropletId(entry.creator);
}

import type { FileIcon } from "../../files/internal/entries.ts";

/** The fields of a Droplets-folder record registration reads. A made app's
 *  record carries its launcher icon and whether it is a Start-menu app. */
export interface DropletRecord {
  id?: unknown;
  name?: string;
  type?: string;
  icon?: FileIcon | null;
  startMenu?: unknown;
  /** A made app's declarations (Make App's stamp, G3): see MadeAppDecl. */
  app?: unknown;
}

/** What Make App stamps onto a made app's record from its project's app
 *  block (sdk/wren/runtime/project-model.ts AppSpec, validated there): the
 *  registry fields the desktop offers without loading the runtime. */
export interface MadeAppDecl {
  /** What it is to the desktop (G5): absent is an app in windows. */
  readonly kind?: "app" | "terminal" | "wallpaper" | "saver";
  readonly scheme?: string;
  readonly opens?: readonly string[];
  readonly openExts?: readonly string[];
  /** Extensions it is offered for in Open With, never as their default. */
  readonly openWithExts?: readonly string[];
  /** Rows it adds to matching files' right-click menus (FileActionSpec's
   *  shape; the icon may be a bare name). */
  readonly fileActions?: readonly {
    id: string;
    label: string;
    icon?: string;
    match: OpenerMatcher | OpenerMatcher[];
  }[];
  readonly creates?: readonly { label: string; type: string; defaultName: string }[];
  readonly packages?: readonly string[];
  readonly launch?: "raise" | "new-window";
  readonly closeToTray?: boolean;
  readonly verbs?: readonly {
    name: string;
    description?: string;
    args?: readonly { name: string; type: string; optional?: boolean }[];
    returns?: string;
  }[];
  readonly events?: readonly {
    name: string;
    description?: string;
    payload?: readonly { name: string; type: string }[];
  }[];
  /** A document app's files (G7): their type is one it opens. */
  readonly document?: { readonly type?: string };
  /** What its About dialog credits: names in the credits catalog
   *  (apps/credits.ts), or credits written out. */
  readonly credits?: readonly (string | AppCredit)[];
}

/** A made app's event topic: its script class, lowercase, dot the event
 *  (Memo Pad's `saved` is `memopad.saved`). */
export function madeAppTopic(label: string, event: string): string {
  return `${pascalCaseLabel(label, label).toLowerCase()}.${event}`;
}

/** `[{name, type}]` as a dictionary's `{name: type}`. */
function paramRecord(v: unknown): Record<string, string | { type: string; optional: true }> {
  const out: Record<string, string | { type: string; optional: true }> = {};
  for (const p of Array.isArray(v) ? v : []) {
    const r = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    if (typeof r.name === "string" && r.name) {
      const type = typeof r.type === "string" ? r.type : "any";
      out[r.name] = r.optional === true ? { type, optional: true } : type;
    }
  }
  return out;
}

/** A matcher as the registry reads it (file-handlers.ts's grammar). */
function openerMatcher(v: unknown): OpenerMatcher | null {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const list = (x: unknown) =>
    typeof x === "string" ? x : Array.isArray(x) ? stringList(x) : undefined;
  const type = typeof r.type === "string" ? r.type : undefined;
  const ext = list(r.ext);
  const under = list(r.under);
  if (type === undefined && ext === undefined && under === undefined) return null;
  return {
    ...(type !== undefined ? { type } : {}),
    ...(ext !== undefined ? { ext } : {}),
    ...(under !== undefined ? { under } : {}),
  };
}

/** A made app's file actions as registry FileActionSpecs: a bare icon name
 *  becomes its `px-` class, and an action with no matcher is left out (it
 *  would be offered on every file). */
function fileActionList(v: unknown): FileActionSpec[] {
  return (Array.isArray(v) ? v : []).flatMap((x: unknown) => {
    const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    if (typeof r.id !== "string" || !r.id || typeof r.label !== "string" || !r.label) return [];
    const raw = Array.isArray(r.match) ? r.match : [r.match];
    const match = raw.flatMap((m: unknown) => {
      const one = openerMatcher(m);
      return one === null ? [] : [one];
    });
    if (!match.length) return [];
    const icon =
      typeof r.icon === "string" && r.icon
        ? r.icon.startsWith("px-")
          ? r.icon
          : `px-${r.icon}`
        : undefined;
    return [{ id: r.id, label: r.label, ...(icon ? { icon } : {}), match }];
  });
}

const stringList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : [];

/** What other programs are told of a made app installed as one of the
 *  computer's, from its stamp: its manifest's `verbs`, `events` and
 *  `fileActions`. */
export function madeAppDictionary(app: unknown, appId: string) {
  const { verbs, events, fileActions } = madeAppRegistryFields(app, appId);
  return {
    ...(verbs ? { verbs } : {}),
    ...(events ? { events } : {}),
    ...(fileActions ? { fileActions } : {}),
  };
}

/** A made app's credits as the registry's: a catalog name is that credit,
 *  and one with no name or license is left out. */
function creditList(v: unknown): AppCredit[] {
  return (Array.isArray(v) ? v : []).flatMap((x: unknown): AppCredit[] => {
    if (typeof x === "string") {
      const known = Object.entries(CREDITS).find(([key]) => key === x);
      return known ? [known[1]] : [];
    }
    const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const text = (key: string) => (typeof r[key] === "string" && r[key] ? r[key] : undefined);
    const name = text("name");
    const license = text("license");
    if (!name || !license) return [];
    const version = text("version");
    const description = text("description");
    const copyright = text("copyright");
    const url = text("url");
    const sourceUrl = text("sourceUrl");
    const note = text("note");
    const licenseText = text("licenseText");
    const licenseFiles = stringList(r.licenseFiles);
    return [
      {
        name,
        ...(version ? { version } : {}),
        ...(description ? { description } : {}),
        license,
        ...(copyright ? { copyright } : {}),
        ...(url ? { url } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(note ? { note } : {}),
        ...(licenseFiles.length ? { licenseFiles } : {}),
        ...(licenseText ? { licenseText } : {}),
      },
    ];
  });
}

/** The registry fields a made app's stamp declares (the record is read
 *  loosely: a hand-edited record must not break registration). A file its
 *  New ▸ row makes carries the app as its creator, so opening it launches
 *  the app. */
export function madeAppRegistryFields(app: unknown, appId: string) {
  const d = (app && typeof app === "object" ? app : {}) as Record<string, unknown>;
  const scheme = typeof d.scheme === "string" && d.scheme ? d.scheme : null;
  const creates = (Array.isArray(d.creates) ? d.creates : []).flatMap((c: unknown) => {
    const r = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    const { label, type, defaultName } = r;
    if (typeof label !== "string" || typeof type !== "string" || typeof defaultName !== "string")
      return [];
    return [{ label, type, defaultName, defaultRecord: { type, creator: appId } }];
  });
  // A document app opens the files it makes.
  const docType =
    d.document && typeof d.document === "object"
      ? (d.document as Record<string, unknown>).type
      : undefined;
  const opens = [
    ...new Set([
      ...stringList(d.opens),
      ...(typeof docType === "string" && docType ? [docType] : []),
    ]),
  ];
  const openExts = stringList(d.openExts);
  const openWithExts = stringList(d.openWithExts);
  const fileActions = fileActionList(d.fileActions);
  const credits = creditList(d.credits);
  const packages = stringList(d.packages);
  const named = (v: unknown) =>
    (Array.isArray(v) ? v : []).flatMap((x: unknown) => {
      const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      return typeof r.name === "string" && r.name ? [r] : [];
    });
  const verbs = Object.fromEntries(
    named(d.verbs).map((v) => [
      v.name as string,
      {
        description: typeof v.description === "string" ? v.description : "",
        args: paramRecord(v.args),
        // The program shows what a verb should show; the dispatcher does not
        // bring its windows forward (one closed to the tray stays there).
        raises: false,
        ...(typeof v.returns === "string" && v.returns !== "void" ? { returns: v.returns } : {}),
      },
    ]),
  );
  const label = appId.startsWith("droplet:") ? appId.slice("droplet:".length) : appId;
  const events = Object.fromEntries(
    named(d.events).map((e) => [
      e.name as string,
      {
        description: typeof e.description === "string" ? e.description : "",
        payload: paramRecord(e.payload),
        topic: madeAppTopic(label, e.name as string),
      },
    ]),
  );
  return {
    ...(scheme ? { scheme } : {}),
    ...(opens.length ? { opens } : {}),
    ...(openExts.length ? { openExts } : {}),
    // Generic files only, as openExts: a typed record has its own app.
    ...(openWithExts.length ? { secondaryOpens: [{ type: "file", ext: openWithExts }] } : {}),
    ...(fileActions.length ? { fileActions } : {}),
    ...(creates.length ? { creates } : {}),
    ...(packages.length ? { packages } : {}),
    ...(credits.length ? { credits } : {}),
    ...(Object.keys(verbs).length ? { verbs } : {}),
    ...(Object.keys(events).length ? { events } : {}),
  };
}

/** The registry row a droplet file becomes (everything but its module).
 *  A Wren script is listed only under Start ▸ Droplets (category
 *  "droplet"); a made app is a real Start-menu app (category "app", so it
 *  shows at /Apps/<Name>.app) unless Make App was told not to. `hidden`
 *  (an ad-hoc Run of a file outside the folder) keeps it out of both. */
export function dropletRegistration(entry: DropletRecord, hidden: boolean) {
  const kind = dropletKind(entry);
  const label = dropletStem(entry.name);
  if (kind === "wrench") {
    const icon = iconBase(entry.icon) || MADE_APP_ICON;
    // A hidden (ad-hoc) run is always an app in windows.
    const appKind = hidden ? "app" : madeAppKind(entry.app);
    return {
      kind,
      appKind,
      label,
      // A visual lists where its kind does: Games, the wallpaper picker, the
      // screensaver pool (G5).
      category: hidden
        ? "shell"
        : appKind !== "app" && appKind !== "terminal"
          ? appKind
          : entry.startMenu === false
            ? "droplet"
            : "app",
      icon,
      fileIcon: icon,
      description: `Made with Wrench (${String(entry.name)})`,
      // A hidden (ad-hoc) run claims nothing: only the installed app does.
      ...(hidden ? {} : madeAppRegistryFields(entry.app, dropletIdForStem(label))),
    } as const;
  }
  return {
    kind: "wren" as const,
    label,
    category: hidden ? "shell" : "droplet",
    icon: "px-script",
    fileIcon: "px-script",
    description: `Wren droplet (${String(entry.name)})`,
  } as const;
}

// ── Made apps (Wrench's Make App, F10) ──────────────────────────────

/** The glyph of a record's icon ({ base } — a record written before icons
 *  had one shape may still hold the bare class). */
function iconBase(icon: unknown): string {
  if (typeof icon === "string") return icon;
  const base = icon && typeof icon === "object" ? (icon as { base?: unknown }).base : null;
  return typeof base === "string" ? base : "";
}

/** What a made app's stamp says it is to the desktop (G5): its `kind`, or
 *  an app in windows when it says nothing it means. */
export function madeAppKind(app: unknown): "app" | "terminal" | "wallpaper" | "saver" {
  const kind = app && typeof app === "object" ? (app as { kind?: unknown }).kind : undefined;
  return kind === "terminal" || kind === "wallpaper" || kind === "saver" ? kind : "app";
}

/** A made app with no icon of its own wears Wrench's. */
export const MADE_APP_ICON = "px-wrench";

/** The launcher class for a project's bare icon name ("" = Wrench's). */
export function madeAppIcon(icon: string): string {
  return icon ? `px-${icon}` : MADE_APP_ICON;
}

/** Why `name` cannot be a made app's name, or null when it can. It becomes
 *  the file name, the Start-menu label and the registry id, so it must be a
 *  plain file name that no other app already uses (`takenLabels`: every
 *  registered app's label except this made app's own). */
export function madeAppNameProblem(name: string, takenLabels: readonly string[]): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give the app a name.";
  if (/[/\\:]/.test(trimmed)) return "An app name cannot contain / \\ or :.";
  if (trimmed.startsWith(".")) return "An app name cannot start with a dot.";
  if (trimmed.length > 64) return "Keep the name under 64 characters.";
  const lower = trimmed.toLowerCase();
  if (takenLabels.some((label) => label.toLowerCase() === lower))
    return `There is already an app called ${trimmed}.`;
  return null;
}

/** The Droplets-folder file a project was made into, found by the source
 *  project's inode (the record's `madeFrom`), or null before its first Make.
 *  A made app opened in Wrench on its own file (its project is gone) is its
 *  own source: Make App updates it in place. */
export function findMadeApp<T extends { id?: unknown; madeFrom?: unknown; type?: string }>(
  entries: readonly T[],
  sourceId: string,
): T | null {
  return (
    entries.find((e) => e.type === "wrench" && (e.madeFrom === sourceId || e.id === sourceId)) ??
    null
  );
}

/** The record Make App writes: the project snapshot as the body, stamped to
 *  its droplet id so opening it launches it, plus what registration reads. */
export function madeAppRecord(opts: {
  body: string;
  stem: string;
  icon: string;
  startMenu: boolean;
  sourceId: string;
  /** The project's app block, as stored (null: every default). */
  app?: MadeAppDecl | null;
  /** The project's own file when it was made: its relative library imports
   *  resolve against it. */
  sourcePath?: string;
  /** The libraries it imports, as their texts by absolute path (F12). */
  libraries?: Readonly<Record<string, string>>;
}) {
  return {
    type: "wrench",
    creator: dropletIdForStem(opts.stem),
    body: opts.body,
    icon: { base: madeAppIcon(opts.icon) },
    startMenu: opts.startMenu,
    madeFrom: opts.sourceId,
    app: opts.app ?? null,
    sourcePath: opts.sourcePath ?? "",
    libraries: opts.libraries ?? {},
  };
}

// Scan the script source for the standard event handlers the runner
// dispatches to — `class Main` statics. Static source analysis (not VM
// reflection — Wren has no respondsTo for statics) keeps detection
// cheap and lets the manifest be generated without booting a VM.
// onOpen takes one parameter, annotated or not (`onOpen(path as FilePath)`).
const HANDLER_RE = {
  onRun: /^\s*static\s+onRun\s*\(\s*\)/m,
  onOpen: /^\s*static\s+onOpen\s*\(\s*[A-Za-z_][A-Za-z0-9_]*(\s+as\s[^\n,]*)?\s*\)/m,
  onIdle: /^\s*static\s+onIdle\s*\(\s*\)/m,
  onQuit: /^\s*static\s+onQuit\s*\(\s*\)/m,
};

export function detectHandlers(source: unknown) {
  // Script metadata accepts foreign values using its original native string conversion.
  // oxlint-disable-next-line typescript/no-base-to-string
  const src = String(source || "");
  const hasMain = /^\s*class\s+Main\b/m.test(src);
  return {
    onRun: hasMain && HANDLER_RE.onRun.test(src),
    onOpen: hasMain && HANDLER_RE.onOpen.test(src),
    onIdle: hasMain && HANDLER_RE.onIdle.test(src),
    onQuit: hasMain && HANDLER_RE.onQuit.test(src),
  };
}

/** Why a droplet script is refused, or null when it may run. A script with
 *  a `class Main` runs only when Main is a Droplet (the bootstrap's
 *  `Droplet`, sdk/wren/stdlib/droplet.wren; design decision 10.10), which
 *  declares the handlers the runner calls. A script with no Main just runs
 *  top to bottom. The message names the line and gives it back fixed, so
 *  the fix is one line. */
export function dropletProblem(source: unknown): string | null {
  // Script metadata accepts foreign values using its original native string conversion.
  // oxlint-disable-next-line typescript/no-base-to-string
  const src = String(source || "");
  const found = /^([ \t]*)class\s+Main\b([^{\n]*)/m.exec(src);
  if (!found) return null;
  if (/^\s*is\s+Droplet\b/.test(found[2] ?? "")) return null;
  const line = src.slice(0, found.index).split("\n").length;
  const text = src.slice(found.index).split("\n")[0] ?? "";
  const fixed = text.replace(
    /class\s+Main\b(\s+is\s+[A-Za-z_][A-Za-z0-9_]*)?/,
    "class Main is Droplet",
  );
  return `Main is not a Droplet, so the droplet did not run. Change line ${String(line)} to:\n  ${fixed.trim()}\nDroplet declares onRun, onOpen, onIdle and onQuit; no import is needed.`;
}
