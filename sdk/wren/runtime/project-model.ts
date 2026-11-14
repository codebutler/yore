// Wrench project model — pure, bun-tested, no DOM/VFS at load.
//
// The `.wrench` file IS the project (one userFS record, so multi-form never
// collides with one-window-per-inode):
//
//   version: 13
//   project:
//     name: Tip Calculator
//     description: ""
//     defaultTarget: tip-calculator
//   forms:
//     - id: f_1
//       form: { … }            (form-model's form record, block style)
//       controls: [ … ]
//       commands: []
//       code: |
//         class Form1 is Form {
//         }
//   modules:
//     - id: m_1
//       name: Module1
//       code: |
//         class Module1 {
//         }
//   resources:               (left out when there are none)
//     - name: Help.md
//       text: |
//         # Help
//     - name: catalogue.json
//       base64: eyJ...
//   tests:                   (left out when there are none)
//     - id: t_1
//       name: Test1
//       code: |
//         import "wren-testie/testie" for Testie, Expect
//   userControls:            (F15; left out when there are none)
//     - id: u_1
//       control: { name: Rating, width: 160, height: 32, handlers? }
//       controls: [ … ]
//       code: |
//         class Rating is UserControl {
//         }
//   records: [ … ]           (left out when there are none)
//
// The text is YAML, written by project-yaml.ts's canonical emitter (code is
// a `|` block, so a one-line edit is a one-line diff) and read by the
// vendored YAML parser; what the parser returns is validated here exactly as
// before, field by field.
//
// A form entry is form-model's form record plus a stable `id`; a module is
// code only. `startup` is a form id, or STARTUP_MAIN — run `Main.run()` from
// a module. `version` is the one format there is: a file with any other
// version is refused, never upgraded (Wrench keeps no backwards compatibility).
//
// The whole project compiles into ONE Wren module (the VM's C shim has no
// module loader), so every form and module class name is one module-level
// name: those are unique across the project, and `projectNames` is what a
// rename checks against. Controls, commands and popups belong to their form (M2):
// each is a getter on the form's run class, unique on that form only.

import type { TypingLevel } from "../language/types.ts";
import { findClass, outline, renameFormClass } from "./code-model.ts";
import { formBasesSource, preludeForms } from "./prelude.ts";
import { PARAM_TYPES, type AppParam, type ParamType } from "./params.ts";
import { readYaml, writeYaml, type YamlRecord, type YamlValue } from "./project-yaml.ts";
import {
  dataRecordName,
  parseRecordUnit,
  recordNameShape,
  recordRecord,
  type RecordField,
  type RecordRule,
  type RecordUnit,
} from "./record-model.ts";
import {
  FormParseError,
  CLASS_NAME_RE,
  blankForm,
  defaultCode,
  formRecord,
  parseFormRecord,
  surfaceRecord,
  sameRecord,
  shareForm,
  type FormDoc,
  type ProjectNames,
  USER_CONTROL_ICONS,
  userControlIcon,
  validateClassName,
} from "./form-model.ts";

/** The project format. A breaking change to the stored shape changes this
 * number; the parser refuses every other one (it never branches on it).
 * Optional text resources are a compatible spelling of resource bytes. */
export const PROJECT_VERSION = 13 as const;
/** What opening a file of another format says. */
export const WRONG_VERSION =
  "This project was made by a different version of Wrench and can't be opened.";
/** The startup object that runs `Main.run()` from a module instead of
 *  showing a form. Form ids start `f_`, so this can never be one. */
export const STARTUP_MAIN = "Main.run()";
export const MAIN_CLASS = "Main";

export interface ProjectInfo {
  /** Program.title; "" means the file's name. */
  readonly name: string;
  readonly description: string;
  /** Search terms for installed apps made from this project. */
  readonly keywords?: readonly string[];
  /** The Run Target used by Start; empty when the project has none. */
  readonly defaultTarget: string;
  /** A form id, or STARTUP_MAIN. */
  readonly startup: string;
  /** The made app's icon (F10): a bare icon name; "" = Wrench's own. */
  readonly icon: string;
  /** What the made app is to the system (G3): the files it opens, its URL
   *  scheme, its New ▸ rows, the discs it needs, how it launches. */
  readonly app: AppSpec;
  /** How much the code's types are checked (design § 5.3; absent:
   *  Standard). Only the editor reads it: no level blocks a Run. */
  readonly typing?: TypingLevel;
  /** Test annotated parameters and results while the IDE runs the program
   *  (design § 5.4): a value that does not fit stops it with a TypeError.
   *  Never in a made app. Absent: off. */
  readonly checkTypes?: boolean;
}

/** One New ▸ row a made app adds to the desktop: a file of `type` named
 *  `defaultName`, which the app then opens. */
export interface AppCreate {
  readonly label: string;
  /** The VFS type code of the file it makes (one the app `opens`). */
  readonly type: string;
  readonly defaultName: string;
}

/** What a made app declares to the system (the registry row's optional
 *  fields, stamped onto the made app's record by Make App so the desktop
 *  offers them without loading the runtime). Every field has a default,
 *  and a project with all of them writes no `app:` block. */
/** What a made app is to the desktop: an app in windows, a wallpaper behind
 *  the windows, or a screensaver the idle timer starts. */
export type AppKind = "app" | "terminal" | "wallpaper" | "saver";

export const APP_KINDS: readonly AppKind[] = ["app", "terminal", "wallpaper", "saver"];

export interface AppSpec {
  /** Project Properties ▸ App ▸ Type. A visual kind shows its startup form
   *  full-desktop when made (in the IDE it runs in a window like any form). */
  readonly kind: AppKind;
  /** A URL scheme it claims besides its own id ("" = none). `<scheme>:rest`
   *  reaches the program's Program.onUrl. */
  readonly scheme: string;
  /** VFS type codes it opens (double-click, Open With): Program.onOpen. */
  readonly opens: readonly string[];
  /** File-name extensions (no dot) it opens. */
  readonly openExts: readonly string[];
  /** Rows it adds to the desktop's New ▸ menu. */
  readonly creates: readonly AppCreate[];
  /** Disc packages it needs (Program.disc mounts one). */
  readonly packages: readonly string[];
  /** What launching it while it runs does: raise its windows, or open a new
   *  copy of its startup form. */
  readonly launch: "raise" | "new-window";
  /** Closing its last window leaves it running (its tray icon keeps it). */
  readonly closeToTray: boolean;
  /** What other programs may ask it: `Apps.tell(app, verb, args)` runs its
   *  `Verbs` class's static method of that name. */
  readonly verbs: readonly AppVerb[];
  /** Topics it sends with `Bus.emit`: declared, so they are its own and
   *  other programs find them in the Dictionary. */
  readonly events: readonly AppEvent[];
  /** A document app (G7): the form that shows one file per window, and the
   *  files it makes. null: not a document app. */
  readonly document: DocumentSpec | null;
  /** The apps one project registers as when it ships with the desktop (a
   *  wallpaper on the desktop and the same project in a window): each its own id,
   *  kind and Start-menu place, each started at its own form. Empty: the
   *  project is one app. The claims above (scheme, file types, New ▸ rows,
   *  packages, verbs, events) are its first `app` entry's. */
  readonly entries: readonly AppEntry[];
}

/** One app a project registers as (`AppSpec.entries`). Which form started
 *  is how the program knows which one it is running as. */
export interface AppEntry {
  /** Its registry id (`serpent`, `serpent-app`): lowercase letters, digits, -. */
  readonly id: string;
  /** Its Start-menu and window label. */
  readonly label: string;
  readonly kind: AppKind;
  /** Where the desktop lists it (`game-beta`, `wallpaper`, …). */
  readonly category: string;
  /** Whether this entry appears in the Start menu (default: yes). */
  readonly startMenu?: boolean;
  /** The form it starts at (a form id). */
  readonly startup: string;
}

/** How a document's file holds its content. */
export type DocumentContent = "text" | "json";

/** The app's `document` block (Project Properties ▸ App ▸ Document). */
export interface DocumentSpec {
  /** The form whose copies are the document windows (its id, as the
   *  startup object is: a rename leaves it pointing at the same form). */
  readonly form: string;
  /** Names the folders (`/Home/Library/<label>/Drafts`,
   *  `/Home/Documents/<label>`) and the recent-files list. */
  readonly label: string;
  /** The VFS record type of its files (the app opens it). */
  readonly type: string;
  /** The files' icon (a glyph name, no `px-`); "" for the app's. */
  readonly icon: string;
  readonly content: DocumentContent;
  /** The document menu's YoreLink… row (G7.3): the app's `scheme` is the
   *  invite's, so it needs one. */
  readonly share: boolean;
  /** The document menu's Export ▸ rows (G7.2): format ids, `md`, `html`… */
  readonly exports: readonly string[];
}

/** The formats a made document app may export (the document menu's
 *  catalogue, less PNG: an image answer needs bytes, G7.6). The program's
 *  `Exports.<format>(value)` answers each as text. */
export const EXPORT_FORMATS = ["pdf", "md", "txt", "html", "csv", "svg"] as const;

/** Whether exporting `format` needs the program's `Exports.<format>(value)`,
 *  given the static methods its `Exports` class has. A text document
 *  exports itself as plain text and Markdown, and any document with text
 *  (its own, or `Exports.txt`'s) as a PDF of it. */
export function exportNeedsMethod(
  content: DocumentContent,
  format: string,
  answered: ReadonlySet<string>,
): boolean {
  if (answered.has(format)) return false;
  if (content === "text" && (format === "txt" || format === "md" || format === "pdf")) return false;
  return !(format === "pdf" && answered.has("txt"));
}

const FORM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a document block cannot be stored, or null. */
export function documentSpecProblem(
  doc: Omit<DocumentSpec, "content"> & { content: string },
): string | null {
  if (!FORM_NAME_RE.test(doc.form)) return "A document app needs its document form.";
  if (!doc.label.trim() || /[/\\]/.test(doc.label))
    return "A document app needs a name for its folders, with no slashes.";
  if (!TYPE_RE.test(doc.type)) return `"${doc.type}" is not a file type.`;
  if (doc.content !== "text" && doc.content !== "json")
    return `"${doc.content}" is not a kind of content: use text or json.`;
  for (const e of doc.exports)
    if (!(EXPORT_FORMATS as readonly string[]).includes(e))
      return `"${e}" is not an export format: use ${EXPORT_FORMATS.join(", ")}.`;
  return null;
}

/** A verb the made app answers. */
export interface AppVerb {
  /** Its name: a `Verbs` static method (`newNote`). */
  readonly name: string;
  readonly description: string;
  /** What `args` (a Map) holds. */
  readonly args: readonly AppParam[];
  /** What it answers ("void": nothing). */
  readonly returns: ParamType | "void";
}

/** A topic the made app sends. */
export interface AppEvent {
  /** Its name; the topic is the app's script class, lowercase, dot the name
   *  (`memopad.saved`). */
  readonly name: string;
  readonly description: string;
  readonly payload: readonly AppParam[];
}

const NAME_RE = /^[a-z][A-Za-z0-9_]*$/;

export const DEFAULT_APP_SPEC: AppSpec = {
  kind: "app",
  scheme: "",
  opens: [],
  openExts: [],
  creates: [],
  packages: [],
  launch: "raise",
  closeToTray: false,
  verbs: [],
  events: [],
  document: null,
  entries: [],
};

/** A registry id an entry may have. */
const APP_ID_RE = /^[a-z][a-z0-9-]*$/;

/** A URL scheme a made app may claim: RFC 3986's shape, lowercase. */
export const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;
/** A VFS type code or a file extension. */
const TYPE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Why `spec` cannot be stored, or null. */
export function appSpecProblem(spec: AppSpec): string | null {
  if (spec.kind !== "app" && spec.document)
    return "A document app opens its files in windows: its Type must be App.";
  if (spec.scheme && !SCHEME_RE.test(spec.scheme))
    return `"${spec.scheme}" is not a URL scheme (a letter, then letters, digits, + . or -).`;
  for (const t of spec.opens) if (!TYPE_RE.test(t)) return `"${t}" is not a file type.`;
  for (const e of spec.openExts)
    if (!TYPE_RE.test(e) || e.startsWith(".")) return `"${e}" is not a file extension.`;
  for (const c of spec.creates) {
    if (!c.label.trim()) return "A New ▸ row needs a label.";
    if (!TYPE_RE.test(c.type)) return `"${c.type}" is not a file type.`;
    if (!c.defaultName.trim()) return `"${c.label}" needs a file name.`;
  }
  for (const p of spec.packages) if (!TYPE_RE.test(p)) return `"${p}" is not a package id.`;
  if (spec.document) {
    const problem = documentSpecProblem(spec.document);
    if (problem) return problem;
    // A shared document's invite is a link in the app's own scheme, so
    // opening it opens the app.
    if (spec.document.share && !spec.scheme)
      return "A shared document app needs a URL scheme (App ▸ Scheme): its invites open with it.";
  }
  const ids = new Set<string>();
  for (const entry of spec.entries) {
    if (!APP_ID_RE.test(entry.id))
      return `"${entry.id}" is not an app id (lowercase letters, digits and -).`;
    if (ids.has(entry.id)) return `Two entries are registered as "${entry.id}".`;
    ids.add(entry.id);
    if (!entry.label.trim()) return `Entry "${entry.id}" needs a label.`;
    if (!entry.category.trim()) return `Entry "${entry.id}" needs a category.`;
  }
  for (const [what, list] of [
    ["verb", spec.verbs],
    ["event", spec.events],
  ] as const) {
    const seen = new Set<string>();
    for (const item of list) {
      if (!NAME_RE.test(item.name))
        return `"${item.name}" is not ${what === "verb" ? "a verb" : "an event"} name (a lowercase name, like ${what === "verb" ? "newNote" : "saved"}).`;
      if (seen.has(item.name)) return `Two ${what}s are named "${item.name}".`;
      seen.add(item.name);
    }
  }
  return null;
}

/** A list field as Project Properties shows it ("note, txt"). */
export function joinList(list: readonly string[]): string {
  return list.join(", ");
}

/** A list field as typed: commas or spaces between items, blanks dropped,
 *  each once. */
export function splitList(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter(Boolean))];
}

/** File extensions as typed (".txt, md"): splitList, leading dots dropped. */
export function splitExts(text: string): string[] {
  return splitList(text.replace(/(^|[\s,])\.+/g, "$1"));
}

/** Whether two specs say the same thing. */
export function sameAppSpec(a: AppSpec, b: AppSpec): boolean {
  return JSON.stringify(appSpecRecord(a)) === JSON.stringify(appSpecRecord(b));
}

/** The spec as stored: only the fields that differ from the defaults, in
 *  one order (null when nothing does). */
export function appSpecRecord(spec: AppSpec): YamlRecord | null {
  const out: { [key: string]: YamlValue } = {};
  if (spec.kind !== "app") out.kind = spec.kind;
  if (spec.scheme) out.scheme = spec.scheme;
  if (spec.opens.length) out.opens = [...spec.opens];
  if (spec.openExts.length) out.openExts = [...spec.openExts];
  if (spec.creates.length)
    out.creates = spec.creates.map((c) => ({
      label: c.label,
      type: c.type,
      defaultName: c.defaultName,
    }));
  if (spec.packages.length) out.packages = [...spec.packages];
  if (spec.launch !== "raise") out.launch = spec.launch;
  if (spec.closeToTray) out.closeToTray = true;
  const params = (list: readonly AppParam[]) =>
    list.map((p) => ({ name: p.name, type: p.type, ...(p.optional ? { optional: true } : {}) }));
  if (spec.verbs.length)
    out.verbs = spec.verbs.map((v) => ({
      name: v.name,
      description: v.description,
      args: params(v.args),
      returns: v.returns,
    }));
  if (spec.events.length)
    out.events = spec.events.map((e) => ({
      name: e.name,
      description: e.description,
      payload: params(e.payload),
    }));
  if (spec.document) {
    const d = spec.document;
    out.document = {
      form: d.form,
      label: d.label,
      type: d.type,
      ...(d.icon ? { icon: d.icon } : {}),
      ...(d.content !== "text" ? { content: d.content } : {}),
      ...(d.share ? { share: true } : {}),
      ...(d.exports.length ? { exports: [...d.exports] } : {}),
    };
  }
  if (spec.entries.length)
    out.entries = spec.entries.map((e) => ({
      id: e.id,
      label: e.label,
      kind: e.kind,
      category: e.category,
      ...(e.startMenu === false ? { startMenu: false } : {}),
      startup: e.startup,
    }));
  return Object.keys(out).length ? out : null;
}

/** An `app:` block read back (a file's, a Y.Doc's, a made app's record).
 *  Absent is every default; a malformed field throws. */
export function parseAppSpec(raw: unknown, at = "project.app"): AppSpec {
  if (raw === undefined || raw === null) return DEFAULT_APP_SPEC;
  if (!isRecord(raw)) throw new FormParseError(`${at} must be a mapping.`);
  const booleanValue = (value: unknown, where: string): boolean => {
    if (typeof value !== "boolean") throw new FormParseError(`${where} must be true or false.`);
    return value;
  };
  const strings = (key: string): string[] => {
    const v = raw[key];
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
      throw new FormParseError(`${at}.${key} must be a list of strings.`);
    return v as string[];
  };
  const rawCreates = raw.creates ?? [];
  if (!Array.isArray(rawCreates)) throw new FormParseError(`${at}.creates must be a list.`);
  const creates = rawCreates.map((c: unknown, i): AppCreate => {
    const where = `${at}.creates[${String(i)}]`;
    if (!isRecord(c)) throw new FormParseError(`${where} must be a mapping.`);
    return {
      label: str(c.label, `${where}.label`),
      type: str(c.type, `${where}.type`),
      defaultName: str(c.defaultName, `${where}.defaultName`),
    };
  });
  const paramList = (v: unknown, where: string): AppParam[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new FormParseError(`${where} must be a list.`);
    return v.map((p: unknown, i) => {
      if (!isRecord(p)) throw new FormParseError(`${where}[${String(i)}] must be a mapping.`);
      const type = p.type ?? "any";
      if (!(PARAM_TYPES as readonly unknown[]).includes(type))
        throw new FormParseError(
          `${where}[${String(i)}].type must be one of ${PARAM_TYPES.join(", ")}.`,
        );
      if (p.optional !== undefined && typeof p.optional !== "boolean")
        throw new FormParseError(`${where}[${String(i)}].optional must be a boolean.`);
      return {
        name: str(p.name, `${where}[${String(i)}].name`),
        type: type as ParamType,
        ...(p.optional === true ? { optional: true } : {}),
      };
    });
  };
  const items = <T>(key: string, read: (r: Record<string, unknown>, where: string) => T): T[] => {
    const v = raw[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new FormParseError(`${at}.${key} must be a list.`);
    return v.map((r: unknown, i) => {
      const where = `${at}.${key}[${String(i)}]`;
      if (!isRecord(r)) throw new FormParseError(`${where} must be a mapping.`);
      return read(r, where);
    });
  };
  const verbs = items("verbs", (r, where): AppVerb => {
    const returns = r.returns ?? "void";
    if (returns !== "void" && !(PARAM_TYPES as readonly unknown[]).includes(returns))
      throw new FormParseError(`${where}.returns must be void or a type.`);
    return {
      name: str(r.name, `${where}.name`),
      description: r.description === undefined ? "" : str(r.description, `${where}.description`),
      args: paramList(r.args, `${where}.args`),
      returns: returns as AppVerb["returns"],
    };
  });
  const events = items(
    "events",
    (r, where): AppEvent => ({
      name: str(r.name, `${where}.name`),
      description: r.description === undefined ? "" : str(r.description, `${where}.description`),
      payload: paramList(r.payload, `${where}.payload`),
    }),
  );
  let document: DocumentSpec | null = null;
  if (raw.document !== undefined && raw.document !== null) {
    const d = raw.document;
    const where = `${at}.document`;
    if (!isRecord(d)) throw new FormParseError(`${where} must be a mapping.`);
    const exports = d.exports ?? [];
    if (!Array.isArray(exports) || exports.some((x) => typeof x !== "string"))
      throw new FormParseError(`${where}.exports must be a list of strings.`);
    const content = d.content ?? "text";
    if (content !== "text" && content !== "json")
      throw new FormParseError(`${where}.content must be text or json.`);
    document = {
      form: str(d.form, `${where}.form`),
      label: str(d.label, `${where}.label`),
      type: str(d.type, `${where}.type`),
      icon: d.icon === undefined ? "" : str(d.icon, `${where}.icon`),
      content,
      share: d.share === true,
      exports: [...new Set(exports as string[])],
    };
  }
  const launch = raw.launch ?? "raise";
  if (launch !== "raise" && launch !== "new-window")
    throw new FormParseError(`${at}.launch must be raise or new-window.`);
  const kindOf = (v: unknown, where: string): AppKind => {
    const k = v ?? "app";
    // Existing projects made with the retired desktop takeover open in a window.
    if (k === "game") return "app";
    if (!APP_KINDS.includes(k as AppKind))
      throw new FormParseError(`${where} must be one of ${APP_KINDS.join(", ")}.`);
    return k as AppKind;
  };
  const kind = kindOf(raw.kind, `${at}.kind`);
  const entries = items(
    "entries",
    (r, where): AppEntry => ({
      id: str(r.id, `${where}.id`),
      label: str(r.label, `${where}.label`),
      kind: kindOf(r.kind, `${where}.kind`),
      category: str(r.category, `${where}.category`),
      ...(r.startMenu === undefined
        ? {}
        : { startMenu: booleanValue(r.startMenu, `${where}.startMenu`) }),
      startup: str(r.startup, `${where}.startup`),
    }),
  );
  const spec: AppSpec = {
    kind,
    scheme: raw.scheme === undefined ? "" : str(raw.scheme, `${at}.scheme`),
    opens: strings("opens"),
    openExts: strings("openExts"),
    creates,
    packages: strings("packages"),
    launch,
    closeToTray: raw.closeToTray === true,
    verbs,
    events,
    document,
    entries,
  };
  const problem = appSpecProblem(spec);
  if (problem) throw new FormParseError(`${at}: ${problem}`);
  return spec;
}

export interface ProjectForm {
  readonly id: string;
  readonly doc: FormDoc;
}

export interface ModuleDoc {
  readonly id: string;
  /** The module's name: the class its code declares for it (`class Module1`). */
  readonly name: string;
  readonly code: string;
}

/** Bytes carried by the project itself. Text stays readable in YAML; base64
 * keeps binary data safe. Both travel with a renamed, moved, or made project. */
export type ProjectResource =
  | { readonly name: string; readonly text: string; readonly base64?: never }
  | { readonly name: string; readonly base64: string; readonly text?: never };

/** Whether `name` is a resource path a project may hold: relative, its
 *  parts separated by "/", none empty, `.` or `..`, and no backslash. */
export function isResourceName(name: string): boolean {
  const parts = name.split("/");
  return (
    !!name && !name.includes("\\") && parts.every((part) => !!part && part !== "." && part !== "..")
  );
}

/** Read embedded resource bytes for Program.resource and project Help. */
export function projectResource(p: ProjectDoc, name: string): Uint8Array | null {
  const resource = p.resources?.find((entry) => entry.name === name);
  if (!resource) return null;
  if (resource.text !== undefined) return new TextEncoder().encode(resource.text);
  return Uint8Array.from(atob(resource.base64), (character) => character.charCodeAt(0));
}

export function parseProjectResources(raw: unknown): ProjectResource[] {
  if (!Array.isArray(raw)) throw new FormParseError("resources must be an array.");
  const resourceNames = new Set<string>();
  return raw.map((entry: unknown, i) => {
    const at = `resources[${String(i)}]`;
    if (!isRecord(entry)) throw new FormParseError(`${at} must be an object.`);
    const name = str(entry.name, `${at}.name`);
    if (!isResourceName(name))
      throw new FormParseError(`${at}.name is not a relative resource path.`);
    if (resourceNames.has(name)) throw new FormParseError(`Two resources are named "${name}".`);
    const hasText = entry.text !== undefined;
    const hasBase64 = entry.base64 !== undefined;
    if (hasText === hasBase64) throw new FormParseError(`${at} must have either text or base64.`);
    if (hasText) {
      const text = str(entry.text, `${at}.text`);
      resourceNames.add(name);
      return { name, text };
    }
    const base64 = str(entry.base64, `${at}.base64`);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64))
      throw new FormParseError(`${at}.base64 is not valid base64.`);
    resourceNames.add(name);
    return { name, base64 };
  });
}

export interface ProjectDoc {
  readonly version: typeof PROJECT_VERSION;
  readonly project: ProjectInfo;
  readonly forms: readonly ProjectForm[];
  readonly modules: readonly ModuleDoc[];
  /** Its test files: modules that compile only in a test VM, never in a
   *  run or a made app. */
  readonly tests: readonly ModuleDoc[];
  readonly resources?: readonly ProjectResource[];
  /** Its UserControls (F15): each a form whose surface a host form embeds
   *  as one control. Its `form` spec is the surface: its class name, its
   *  size and its own events; its controls and code are a form's. */
  readonly userControls: readonly ProjectForm[];
  /** Its Records (F16 § 3): project-level types, each generating a class
   *  with a cell per field, a `<Name>Data` record and its rules. */
  readonly records: readonly RecordUnit[];
}

function randomId(prefix: string): string {
  return prefix + Math.random().toString(36).slice(2, 10);
}
export const newFormId = () => randomId("f_");
export const newModuleId = () => randomId("m_");
export const newUserControlId = () => randomId("u_");
export const newRecordId = () => randomId("r_");
export const newTestId = () => randomId("t_");

/** A new UserControl's class shell. */
export function userControlCode(name: string): string {
  return `class ${name} is UserControl {\n}\n`;
}

/** The size a new UserControl's surface starts at. */
export const USER_CONTROL_SIZE = { width: 160, height: 40 } as const;

/** A UserControl as the file writes it: its surface's own `control` spec
 *  (name, size, the surface's handlers), its controls, its tray and its code. It has
 *  no Text, menus or window switches. In memory it is a FormDoc, so the
 *  designer edits it with a form's store; those fields keep their defaults. */
export function userControlRecord(doc: FormDoc): YamlRecord {
  const { form } = doc;
  const handlers = form.handlers && Object.keys(form.handlers).length;
  const record = formRecord(doc);
  return {
    control: {
      name: form.name,
      width: form.width,
      height: form.height,
      ...(handlers
        ? {
            handlers: Object.fromEntries(
              Object.entries(form.handlers).sort((a, b) => {
                const left = a.join(","),
                  right = b.join(",");
                return left < right ? -1 : left > right ? 1 : 0;
              }),
            ),
          }
        : {}),
      ...surfaceRecord(form),
    },
    controls: record.controls ?? [],
    // Its component tray (F16 § 4), as a form's.
    ...(record.tray ? { tray: record.tray } : {}),
    code: doc.code,
  };
}

function parseUserControlRecord(raw: Record<string, unknown>, at: string): FormDoc {
  const spec = raw.control;
  if (!isRecord(spec)) throw new FormParseError(`${at}control must be an object.`);
  const name = str(spec.name, `${at}control.name`);
  return parseFormRecord(
    {
      form: {
        name,
        width: spec.width ?? USER_CONTROL_SIZE.width,
        height: spec.height ?? USER_CONTROL_SIZE.height,
        ...(spec.handlers === undefined ? {} : { handlers: spec.handlers }),
        ...(spec.exposed === undefined ? {} : { exposed: spec.exposed }),
        ...(spec.raises === undefined ? {} : { raises: spec.raises }),
        ...(spec.icon === undefined ? {} : { icon: spec.icon }),
        ...(spec.slots === undefined ? {} : { slots: spec.slots }),
      },
      controls: raw.controls ?? [],
      ...(raw.tray === undefined ? {} : { tray: raw.tray }),
      code: raw.code ?? userControlCode(name),
    },
    at,
    { userControl: true },
  );
}

export function moduleCode(name: string): string {
  return `class ${name} {\n}\n`;
}

/** A new project: one blank Form1, which is the startup object. */
export function blankProject(formId = "f_1"): ProjectDoc {
  return {
    version: PROJECT_VERSION,
    project: {
      name: "",
      description: "",
      defaultTarget: "",
      startup: formId,
      icon: "",
      app: DEFAULT_APP_SPEC,
    },
    forms: [{ id: formId, doc: blankForm() }],
    modules: [],
    tests: [],
    userControls: [],
    records: [],
  };
}

/** A one-form app starter with a visible window run target. */
export function formAppProject(): ProjectDoc {
  const base = blankProject();
  return {
    ...base,
    project: {
      ...base.project,
      defaultTarget: "form-app",
      app: {
        ...base.project.app,
        entries: [
          {
            id: "form-app",
            label: "Form App",
            kind: "app",
            category: "app",
            startup: base.project.startup,
          },
        ],
      },
    },
  };
}

/** A project with no forms, modules or run targets. */
export function emptyProject(): ProjectDoc {
  return {
    version: PROJECT_VERSION,
    project: {
      name: "",
      description: "",
      defaultTarget: "",
      startup: STARTUP_MAIN,
      icon: "",
      app: DEFAULT_APP_SPEC,
    },
    forms: [],
    modules: [],
    tests: [],
    userControls: [],
    records: [],
  };
}

/** A new project with no forms: one module whose `Main.run()` builds its
 *  window in code, the startup object. */
export function codeOnlyProject(moduleId = "m_main"): ProjectDoc {
  return {
    version: PROJECT_VERSION,
    project: {
      name: "",
      description: "",
      defaultTarget: "code-app",
      startup: STARTUP_MAIN,
      icon: "",
      app: {
        ...DEFAULT_APP_SPEC,
        entries: [
          {
            id: "code-app",
            label: "Code App",
            kind: "app",
            category: "app",
            startup: STARTUP_MAIN,
          },
        ],
      },
    },
    forms: [],
    modules: [
      {
        id: moduleId,
        name: MAIN_CLASS,
        code: [
          "// The program starts here. It builds its window in code; it runs",
          "// until the window closes (or Program.end()).",
          'import "gui/toolkit" for Window, Box, Text',
          "",
          "class Main {",
          "  static run() {",
          '    Window.new().title("Program").setBodySize(320, 120).children([',
          '      Box.new().flow("column").p(16).children([Text.new("Hello from code.")])',
          "    ]).show()",
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
    tests: [],
    userControls: [],
    records: [],
  };
}

/** A command-line project: Main.run() reads and writes the attached terminal. */
export function terminalProject(): ProjectDoc {
  const base = codeOnlyProject();
  return {
    ...base,
    project: {
      ...base.project,
      defaultTarget: "terminal-app",
      app: {
        ...base.project.app,
        kind: "terminal",
        entries: [
          {
            id: "terminal-app",
            label: "Terminal App",
            kind: "terminal",
            category: "app",
            startup: STARTUP_MAIN,
          },
        ],
      },
    },
    modules: [
      {
        id: "m_main",
        name: MAIN_CLASS,
        code: [
          'import "system/terminal" for Terminal',
          "",
          "class Main {",
          "  static run() {",
          '    Terminal.write("Your name? ")',
          "    var name = Terminal.readLine()",
          '    if (name == null || name.trim() == "") name = "world"',
          '    System.print("Hello, %(name)!")',
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
  };
}

/** A text document app: one editable document form, with Save, drafts,
 *  recents and one window per file supplied by the document runtime. */
export function documentProject(): ProjectDoc {
  const base = blankProject();
  const form = base.forms[0];
  return {
    ...base,
    project: {
      ...base.project,
      defaultTarget: "document-app",
      name: "Document App",
      icon: "note",
      app: {
        ...base.project.app,
        opens: ["wrench-doc"],
        creates: [{ label: "Document", type: "wrench-doc", defaultName: "Untitled Document" }],
        entries: [
          {
            id: "document-app",
            label: "Document App",
            kind: "app",
            category: "app",
            startup: form.id,
          },
        ],
        document: {
          form: form.id,
          label: "Documents",
          type: "wrench-doc",
          icon: "note",
          content: "text",
          share: false,
          exports: [],
        },
      },
    },
    forms: [
      {
        id: form.id,
        doc: {
          ...form.doc,
          form: {
            ...form.doc.form,
            name: "DocumentForm",
            text: "Document",
            width: 640,
            height: 480,
            handlers: { Load: "formLoad" },
          },
          controls: [
            {
              id: "c_editor",
              type: "TextArea",
              name: "editor",
              x: 0,
              y: 0,
              width: 640,
              height: 480,
              tabIndex: 0,
              handlers: { Input: "editorInput" },
              props: { widthSizing: "fill", heightSizing: "fill" },
            },
          ],
          code: [
            'import "gui/form" for Form, FormLoadEvent',
            'import "gui/toolkit" for TextArea, TextControlInputEvent',
            'import "gui/document" for DocumentChange',
            "",
            "class DocumentForm is Form {",
            "  formLoad(e as FormLoadEvent) {",
            "    editor.value = document.value",
            "    document.onChange {|change as DocumentChange| editor.value = document.value }",
            "  }",
            "  editorInput(e as TextControlInputEvent(of TextArea)) {",
            '    document.set(editor.value, "Typing")',
            "  }",
            "}",
            "",
          ].join("\n"),
        },
      },
    ],
  };
}

// ── Lookup ────────────────────────────────────────────────────────────────

export function formById(p: ProjectDoc, id: string): ProjectForm | undefined {
  return p.forms.find((f) => f.id === id);
}

export function userControlById(p: ProjectDoc, id: string): ProjectForm | undefined {
  return p.userControls.find((u) => u.id === id);
}

export function moduleById(p: ProjectDoc, id: string): ModuleDoc | undefined {
  return p.modules.find((m) => m.id === id);
}

/** Every form and module class name, except the one `owner` (a form or
 *  module id) has → what uses it. */
export function projectNames(p: ProjectDoc, owner: string | null = null): ProjectNames {
  const out = new Map<string, string>();
  for (const f of p.forms)
    if (f.id !== owner) out.set(f.doc.form.name, `the form ${f.doc.form.name}`);
  for (const m of p.modules) if (m.id !== owner) out.set(m.name, `the module ${m.name}`);
  for (const t of p.tests) if (t.id !== owner) out.set(t.name, `the test ${t.name}`);
  for (const u of p.userControls)
    if (u.id !== owner) out.set(u.doc.form.name, `the UserControl ${u.doc.form.name}`);
  for (const r of p.records)
    if (r.id !== owner) {
      out.set(r.name, `the Record ${r.name}`);
      out.set(dataRecordName(r.name), `the Record ${r.name}'s plain shape`);
    }
  return out;
}

/** Every name in the project (for picking a free `FormN` / `ModuleN`). */
function allNames(p: ProjectDoc): Set<string> {
  return new Set(projectNames(p).keys());
}

function freeName(p: ProjectDoc, prefix: string): string {
  const taken = allNames(p);
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${String(n)}`)) return `${prefix}${String(n)}`;
}

/** A readable reason a module name is unusable, or null. */
export function validateModuleName(
  p: ProjectDoc,
  id: string,
  name: string,
  reserved: ReadonlySet<string> = new Set(),
): string | null {
  return validateClassName(name, reserved, projectNames(p, id), "a module");
}

// ── Edits (each returns a new project; untouched entries keep identity) ────

export function replaceForm(p: ProjectDoc, id: string, doc: FormDoc): ProjectDoc {
  const forms = p.forms.map((f) => {
    if (f.id !== id || f.doc === doc) return f;
    return { id, doc };
  });
  return forms.some((form, index) => form !== p.forms[index]) ? { ...p, forms } : p;
}

export function addForm(p: ProjectDoc, id = newFormId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Form");
  const base = blankForm();
  const doc: FormDoc = {
    ...base,
    form: { ...base.form, name, text: name },
    code: defaultCode(name),
  };
  return {
    project: {
      ...p,
      project:
        p.forms.length === 0 && p.project.startup === STARTUP_MAIN && !hasMainRun(p)
          ? { ...p.project, startup: id }
          : p.project,
      forms: [...p.forms, { id, doc }],
    },
    id,
  };
}

export function addUserControl(
  p: ProjectDoc,
  id = newUserControlId(),
): { project: ProjectDoc; id: string } {
  const name = freeName(p, "UserControl");
  const base = blankForm();
  // A glyph no other UserControl of the project wears yet.
  const worn = new Set(p.userControls.map((u) => userControlIcon(u.doc.form)));
  const icon = USER_CONTROL_ICONS.find((i) => !worn.has(i)) ?? USER_CONTROL_ICONS[0];
  const doc: FormDoc = {
    ...base,
    form: { ...base.form, name, text: name, ...USER_CONTROL_SIZE, userControl: true, icon },
    code: userControlCode(name),
  };
  return { project: { ...p, userControls: [...p.userControls, { id, doc }] }, id };
}

/** The UserControls that place `id` on their surfaces, directly or inside
 *  another, and `id` itself: none of them may be placed on `id`'s surface,
 *  which would never finish building. */
export function userControlsPlacing(p: ProjectDoc, id: string): Set<string> {
  const byName = new Map(p.userControls.map((u) => [u.doc.form.name, u.id]));
  const placedBy = new Map<string, string[]>();
  for (const u of p.userControls)
    for (const c of u.doc.controls) {
      const placed = byName.get(c.type);
      if (placed !== undefined) placedBy.set(placed, [...(placedBy.get(placed) ?? []), u.id]);
    }
  const out = new Set<string>();
  const visit = (at: string) => {
    if (out.has(at)) return;
    out.add(at);
    for (const up of placedBy.get(at) ?? []) visit(up);
  };
  visit(id);
  return out;
}

/** A UserControl that places itself, directly or through others (a hand-edited
 *  file can say so), or null. A run refuses one. */
export function selfPlacingUserControl(p: ProjectDoc): ProjectForm | null {
  for (const u of p.userControls) {
    const byName = new Map(p.userControls.map((x) => [x.doc.form.name, x.id]));
    const inside = u.doc.controls.flatMap((c) => byName.get(c.type) ?? []);
    const placing = userControlsPlacing(p, u.id);
    if (inside.some((id) => placing.has(id))) return u;
  }
  return null;
}

/** A removed UserControl's placed instances stay on their forms, drawn as
 *  placeholders (registry.ts placeholderType) until one is back. */
export function recordById(p: ProjectDoc, id: string): RecordUnit | undefined {
  return p.records.find((r) => r.id === id);
}

/** A new, empty Record (`Record1`): fields and rules come from its editor. */
export function addRecord(p: ProjectDoc, id = newRecordId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Record");
  const unit: RecordUnit = { id, name, fields: [], rules: [] };
  return { project: { ...p, records: [...p.records, unit] }, id };
}

/** A readable reason a Record name is unusable, or null. */
export function validateRecordName(
  p: ProjectDoc,
  id: string,
  name: string,
  reserved: ReadonlySet<string> = new Set(),
): string | null {
  return (
    recordNameShape(name) ??
    validateClassName(name, reserved, projectNames(p, id), "a Record") ??
    (projectNames(p, id).has(dataRecordName(name))
      ? `${dataRecordName(name)} is already ${String(projectNames(p, id).get(dataRecordName(name)))} in this project.`
      : null)
  );
}

/** Renames a Record (throws the reason when the name is unusable). Code
 *  that names the old class is left to the diagnostics. */
export function renameRecord(
  p: ProjectDoc,
  id: string,
  name: string,
  reserved?: ReadonlySet<string>,
): ProjectDoc {
  const unit = recordById(p, id);
  if (!unit) return p;
  if (unit.name === name) return p;
  const problem = validateRecordName(p, id, name, reserved);
  if (problem) throw new Error(problem);
  return { ...p, records: p.records.map((r) => (r.id === id ? { ...r, name } : r)) };
}

/** A Record's fields and rules, as its editor leaves them. */
export function setRecordSpec(
  p: ProjectDoc,
  id: string,
  fields: readonly RecordField[],
  rules: readonly RecordRule[],
): ProjectDoc {
  const unit = recordById(p, id);
  if (!unit) return p;
  return { ...p, records: p.records.map((r) => (r.id === id ? { ...r, fields, rules } : r)) };
}

export function removeRecord(p: ProjectDoc, id: string): ProjectDoc {
  const records = p.records.filter((r) => r.id !== id);
  return records.length === p.records.length ? p : { ...p, records };
}

export function removeUserControl(p: ProjectDoc, id: string): ProjectDoc {
  const userControls = p.userControls.filter((u) => u.id !== id);
  return userControls.length === p.userControls.length ? p : { ...p, userControls };
}

/** Removing the startup form moves the startup to the first form left, or to
 *  `Main.run()` when none is. */
export function removeForm(p: ProjectDoc, id: string): ProjectDoc {
  const forms = p.forms.filter((f) => f.id !== id);
  if (forms.length === p.forms.length) return p;
  const startup = p.project.startup === id ? (forms[0]?.id ?? STARTUP_MAIN) : p.project.startup;
  const entries = p.project.app.entries.filter((entry) => entry.startup !== id);
  return {
    ...p,
    forms,
    project: resolveDefaultTarget({ ...p.project, startup, app: { ...p.project.app, entries } }),
  };
}

export function addModule(p: ProjectDoc, id = newModuleId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Module");
  return {
    project: { ...p, modules: [...p.modules, { id, name, code: moduleCode(name) }] },
    id,
  };
}

export function removeModule(p: ProjectDoc, id: string): ProjectDoc {
  const modules = p.modules.filter((m) => m.id !== id);
  return modules.length === p.modules.length ? p : { ...p, modules };
}

/** Rename a module; its class line follows (as a form's does). Throws with
 *  the reason when the name is refused. */
export function renameModule(
  p: ProjectDoc,
  id: string,
  name: string,
  reserved?: ReadonlySet<string>,
): ProjectDoc {
  const mod = moduleById(p, id);
  if (!mod || mod.name === name) return p;
  const reason = validateModuleName(p, id, name, reserved);
  if (reason) throw new Error(reason);
  return setModule(p, id, { name, code: renameFormClass(mod.code, mod.name, name) });
}

export function setModuleCode(p: ProjectDoc, id: string, code: string): ProjectDoc {
  return setModule(p, id, { code });
}

function setModule(p: ProjectDoc, id: string, change: Partial<ModuleDoc>): ProjectDoc {
  const modules = p.modules.map((m) => {
    if (m.id !== id) return m;
    const next = { ...m, ...change };
    if (next.name === m.name && next.code === m.code) return m;
    return next;
  });
  return modules.some((module, index) => module !== p.modules[index]) ? { ...p, modules } : p;
}

/** A new test file: one passing example, the imports a test needs. */
export function testCode(name: string): string {
  return [
    'import "wren-testie/testie" for Testie, Expect',
    'import "system/testing" for TestRun, Fake',
    "",
    `Testie.test("${name}") {|it, skip|`,
    '  it.should("pass") {',
    "    Expect.value(1 + 1).toEqual(2)",
    "  }",
    "}",
    "",
  ].join("\n");
}

export function testById(p: ProjectDoc, id: string): ModuleDoc | undefined {
  return p.tests.find((t) => t.id === id);
}

export function addTest(p: ProjectDoc, id = newTestId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Test");
  return { project: { ...p, tests: [...p.tests, { id, name, code: testCode(name) }] }, id };
}

export function removeTest(p: ProjectDoc, id: string): ProjectDoc {
  const tests = p.tests.filter((t) => t.id !== id);
  return tests.length === p.tests.length ? p : { ...p, tests };
}

/** Rename a test file; a class line of the old name follows. Throws with
 *  the reason when the name is refused. */
export function renameTest(
  p: ProjectDoc,
  id: string,
  name: string,
  reserved?: ReadonlySet<string>,
): ProjectDoc {
  const t = testById(p, id);
  if (!t || t.name === name) return p;
  const reason = validateClassName(name, reserved ?? new Set(), projectNames(p, id), "a test");
  if (reason) throw new Error(reason);
  return setTest(p, id, { name, code: renameFormClass(t.code, t.name, name) });
}

export function setTestCode(p: ProjectDoc, id: string, code: string): ProjectDoc {
  return setTest(p, id, { code });
}

function setTest(p: ProjectDoc, id: string, change: Partial<ModuleDoc>): ProjectDoc {
  const tests = p.tests.map((t) => {
    if (t.id !== id) return t;
    const next = { ...t, ...change };
    if (next.name === t.name && next.code === t.code) return t;
    return next;
  });
  return tests.some((test, index) => test !== p.tests[index]) ? { ...p, tests } : p;
}

/** The resources that hold a project's test snapshots start with this
 *  (`snapshots/empty board.png`). */
export const SNAPSHOT_PREFIX = "snapshots/";

/** `name`, when it can be a file name (no slash, no backslash, not `.` or
 *  `..`, no control character, not empty); throws otherwise. */
export function checkSnapshotName(name: string): string {
  if (
    !name ||
    name === "." ||
    name === ".." ||
    /[\\/]/.test(name) ||
    Array.from(name).some((char) => char.charCodeAt(0) < 32)
  )
    throw new Error(`Snapshot names are file names: ${JSON.stringify(name)} is not one.`);
  return name;
}

/** The project resource that holds snapshot `name`'s picture. */
export function snapshotResourceName(name: string): string {
  return `${SNAPSHOT_PREFIX}${checkSnapshotName(name)}.png`;
}

/** What a made app carries: the project without its tests and their
 *  snapshot resources (`snapshots/…`). */
export function withoutTests(p: ProjectDoc): ProjectDoc {
  const resources = p.resources?.filter((r) => !r.name.startsWith(SNAPSHOT_PREFIX));
  return { ...p, tests: [], ...(p.resources ? { resources } : {}) };
}

export function setProjectInfo(p: ProjectDoc, info: Partial<ProjectInfo>): ProjectDoc {
  const next = resolveDefaultTarget({ ...p.project, ...info });
  if (
    next.name === p.project.name &&
    next.description === p.project.description &&
    next.defaultTarget === p.project.defaultTarget &&
    next.startup === p.project.startup &&
    next.icon === p.project.icon &&
    (next.typing ?? "standard") === (p.project.typing ?? "standard") &&
    (next.checkTypes === true) === (p.project.checkTypes === true) &&
    sameAppSpec(next.app, p.project.app)
  )
    return p;
  return { ...p, project: next };
}

/** The one Run Target chosen for Start, or null until the project has one. */
export function defaultRunTarget(p: ProjectDoc): AppEntry | null {
  return p.project.app.entries.find((entry) => entry.id === p.project.defaultTarget) ?? null;
}

export function resolveDefaultTarget(info: ProjectInfo): ProjectInfo {
  const entry =
    info.app.entries.find((item) => item.id === info.defaultTarget) ?? info.app.entries.at(0);
  return {
    ...info,
    defaultTarget: entry?.id ?? "",
    startup: entry?.startup ?? info.startup,
    app: { ...info.app, kind: entry?.kind ?? "app" },
  };
}

/** Whether some module declares `class Main` with a `static run()`. */
export function hasMainRun(p: ProjectDoc): boolean {
  return p.modules.some((m) => {
    const cls = findClass(outline(m.code), MAIN_CLASS);
    return !!cls?.members.some(
      (member) => member.kind === "static" && member.name === "run" && !member.params.length,
    );
  });
}

/** The startup object as Project Properties and the Explorer show it. */
export function startupLabel(p: ProjectDoc): string {
  if (p.project.startup === STARTUP_MAIN) return STARTUP_MAIN;
  return formById(p, p.project.startup)?.doc.form.name ?? "(none)";
}

// ── One compile for the whole project ─────────────────────────────────────

export interface SourceUnit {
  /** A form or module id. */
  readonly id: string;
  readonly kind: "form" | "module" | "usercontrol";
  readonly name: string;
  /** The unit's first line in the combined source (1-based). */
  readonly startLine: number;
  readonly lineCount: number;
}

export interface ProjectSource {
  readonly source: string;
  readonly units: readonly SourceUnit[];
  /** The generated lines before the first unit: the forms' base classes. */
  readonly prefixLines: number;
}

/** The forms' generated base classes, then every module, then every form,
 *  as one Wren text: one compile, so any file can name a class another
 *  declares (a separate compile per file could not see a class declared by
 *  a later one), and a form's tray and bound rows — in its base class —
 *  can name a module's class. Each unit starts on a fresh line and keeps
 *  its own line numbers through `locateLine`. */
export function projectSource(p: ProjectDoc): ProjectSource {
  const parts: string[] = [];
  const units: SourceUnit[] = [];
  let line = 1;
  const bases = formBasesSource(preludeForms(p.forms));
  if (bases) {
    const text = bases.endsWith("\n") ? bases : bases + "\n";
    parts.push(text);
    line += text.split("\n").length - 1;
  }
  const prefixLines = line - 1;
  const add = (id: string, kind: SourceUnit["kind"], name: string, code: string) => {
    const text = code.endsWith("\n") ? code : code + "\n";
    const lineCount = text.split("\n").length - 1;
    units.push({ id, kind, name, startLine: line, lineCount });
    parts.push(text);
    line += lineCount;
  };
  for (const m of p.modules) add(m.id, "module", m.name, m.code);
  for (const u of p.userControls) add(u.id, "usercontrol", u.doc.form.name, u.doc.code);
  for (const f of p.forms) add(f.id, "form", f.doc.form.name, f.doc.code);
  return { source: parts.join(""), units, prefixLines };
}

/** A combined-source line back in its unit's own numbering. A line past the
 *  last unit (an unterminated string running off the end) lands on the last
 *  unit's last line. */
export function locateLine(
  units: readonly SourceUnit[],
  line: number,
): { unit: SourceUnit; line: number } | null {
  if (!units.length || line < units[0].startLine) return null;
  for (const unit of units)
    if (line < unit.startLine + unit.lineCount) return { unit, line: line - unit.startLine + 1 };
  const last = units[units.length - 1];
  return { unit: last, line: Math.max(1, last.lineCount) };
}

// ── Serialization ─────────────────────────────────────────────────────────

export function serializeProject(p: ProjectDoc): string {
  const ordered = {
    version: p.version,
    project: {
      name: p.project.name,
      description: p.project.description,
      ...(p.project.keywords?.length ? { keywords: p.project.keywords } : {}),
      ...(p.project.defaultTarget ? { defaultTarget: p.project.defaultTarget } : {}),
      ...(p.project.icon ? { icon: p.project.icon } : {}),
      ...(p.project.typing && p.project.typing !== "standard" ? { typing: p.project.typing } : {}),
      ...(p.project.checkTypes ? { checkTypes: true } : {}),
      ...withApp(appSpecRecord({ ...p.project.app, kind: "app" })),
    },
    forms: p.forms.map((f) => ({ id: f.id, ...formRecord(f.doc) })),
    modules: p.modules.map((m) => ({ id: m.id, name: m.name, code: m.code })),
    ...(p.resources?.length
      ? {
          resources: p.resources.map((r) =>
            r.text !== undefined
              ? { name: r.name, text: r.text }
              : { name: r.name, base64: r.base64 },
          ),
        }
      : {}),
    ...(p.tests.length
      ? { tests: p.tests.map((t) => ({ id: t.id, name: t.name, code: t.code })) }
      : {}),
    ...(p.userControls.length
      ? { userControls: p.userControls.map((u) => ({ id: u.id, ...userControlRecord(u.doc) })) }
      : {}),
    ...(p.records.length ? { records: p.records.map(recordRecord) } : {}),
  };
  return writeYaml(ordered);
}

const withApp = (app: YamlRecord | null) => (app ? { app } : {});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new FormParseError(`${what} must be a string.`);
  return value;
}

/** Validates. An empty body is a new project (the manifest's
 *  `defaultRecord` and the draft body both start empty). A file of another
 *  version is refused with one plain message: without it, a draft saved
 *  before a shape change would fail deep in field validation and read like
 *  corruption. */
export function parseProject(text: string): ProjectDoc {
  if (!text.trim()) return blankProject();
  // Wrench before version 7 wrote JSON. It is refused like any other old
  // version (never converted), before the YAML reader sees it.
  if (text.trimStart().startsWith("{")) throw new FormParseError(WRONG_VERSION);
  let raw: unknown;
  try {
    raw = readYaml(text);
  } catch (err) {
    throw new FormParseError(`Not a Wrench project: ${(err as Error).message}`);
  }
  if (!isRecord(raw)) throw new FormParseError("Not a Wrench project: the body is not a mapping.");
  if (raw.version !== PROJECT_VERSION) throw new FormParseError(WRONG_VERSION);
  const info = isRecord(raw.project) ? raw.project : {};
  if ("startup" in info) throw new FormParseError("project.startup was replaced by defaultTarget.");
  if (isRecord(info.app) && "kind" in info.app)
    throw new FormParseError("project.app.kind is determined by the default Run Target.");
  const rawForms = raw.forms ?? [];
  const rawModules = raw.modules ?? [];
  const rawResources = raw.resources ?? [];
  if (!Array.isArray(rawForms)) throw new FormParseError("forms must be an array.");
  if (!Array.isArray(rawModules)) throw new FormParseError("modules must be an array.");
  const rawTests = raw.tests ?? [];
  if (!Array.isArray(rawTests)) throw new FormParseError("tests must be an array.");
  const resources = parseProjectResources(rawResources);
  const rawUserControls = raw.userControls ?? [];
  if (!Array.isArray(rawUserControls)) throw new FormParseError("userControls must be an array.");
  const userControls: ProjectForm[] = rawUserControls.map((entry: unknown, i) => {
    const at = `userControls[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`userControls[${String(i)}] must be an object.`);
    return { id: str(entry.id, `${at}id`), doc: parseUserControlRecord(entry, at) };
  });
  const rawRecords = raw.records ?? [];
  if (!Array.isArray(rawRecords)) throw new FormParseError("records must be an array.");
  const records: RecordUnit[] = rawRecords.map((entry: unknown, i) => {
    const at = `records[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`records[${String(i)}] must be an object.`);
    return parseRecordUnit(entry, at);
  });
  const forms: ProjectForm[] = rawForms.map((entry: unknown, i) => {
    const at = `forms[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`forms[${String(i)}] must be an object.`);
    const doc = parseFormRecord(entry, at);
    return { id: str(entry.id, `${at}id`), doc };
  });
  const parseModule = (
    at: string,
    entry: unknown,
    fallback: (name: string) => string,
  ): ModuleDoc => {
    if (!isRecord(entry)) throw new FormParseError(`${at} must be an object.`);
    const name = str(entry.name, `${at}.name`);
    if (!CLASS_NAME_RE.test(name))
      throw new FormParseError(`${at}.name "${name}" is not a valid name.`);
    return {
      id: str(entry.id, `${at}.id`),
      name,
      code: entry.code === undefined ? fallback(name) : str(entry.code, `${at}.code`),
    };
  };
  const modules = rawModules.map((entry: unknown, i) =>
    parseModule(`modules[${String(i)}]`, entry, moduleCode),
  );
  const tests = rawTests.map((entry: unknown, i) =>
    parseModule(`tests[${String(i)}]`, entry, testCode),
  );
  // Ids are identity (tabs, stores, the run's forms); form and module names
  // are one Wren module's classes (a form's controls are checked by its
  // parse). Either repeated is a file no Wrench wrote.
  const ids = new Set<string>();
  const names = new Set<string>();
  const claim = (set: Set<string>, value: string, what: string) => {
    if (set.has(value)) throw new FormParseError(`Two things in this project ${what} "${value}".`);
    set.add(value);
  };
  for (const f of forms) {
    claim(ids, f.id, "have the id");
    claim(names, f.doc.form.name, "are named");
    for (const c of f.doc.controls) claim(ids, c.id, "have the id");
    for (const m of [...f.doc.commands, ...f.doc.popups]) claim(ids, m.id, "have the id");
    // Controls, commands and popups are the form's run class's getters: one
    // name each on their form (another form may reuse it). A YoreLink merge
    // may briefly hold two (the host renames one); a file never does.
    const own = new Set<string>();
    for (const o of [...f.doc.controls, ...f.doc.commands, ...f.doc.popups])
      if (o.name) claim(own, o.name, `on ${f.doc.form.name} are named`);
  }
  for (const m of modules) {
    claim(ids, m.id, "have the id");
    claim(names, m.name, "are named");
  }
  for (const t of tests) {
    claim(ids, t.id, "have the id");
    claim(names, t.name, "are named");
  }
  for (const u of userControls) {
    claim(ids, u.id, "have the id");
    claim(names, u.doc.form.name, "are named");
    for (const c of u.doc.controls) claim(ids, c.id, "have the id");
    const own = new Set<string>();
    for (const c of u.doc.controls)
      if (c.name) claim(own, c.name, `on ${u.doc.form.name} are named`);
  }
  for (const r of records) {
    claim(ids, r.id, "have the id");
    claim(names, r.name, "are named");
    claim(names, dataRecordName(r.name), "are named");
  }
  const app = parseAppSpec(info.app);
  const defaultTarget =
    info.defaultTarget === undefined ? "" : str(info.defaultTarget, "project.defaultTarget");
  if (
    (app.entries.length > 0 || defaultTarget !== "") &&
    !app.entries.some((entry) => entry.id === defaultTarget)
  )
    throw new FormParseError("project.defaultTarget must name a Run Target.");
  const project = resolveDefaultTarget({
    name: typeof info.name === "string" ? info.name : "",
    description: typeof info.description === "string" ? info.description : "",
    ...(Array.isArray(info.keywords) &&
    info.keywords.every((keyword) => typeof keyword === "string")
      ? { keywords: info.keywords }
      : {}),
    defaultTarget,
    startup: forms[0]?.id ?? STARTUP_MAIN,
    icon: typeof info.icon === "string" ? info.icon : "",
    app,
    ...(info.typing === "strict" || info.typing === "off" ? { typing: info.typing } : {}),
    ...(info.checkTypes === true ? { checkTypes: true } : {}),
  });
  return {
    version: PROJECT_VERSION,
    project,
    forms,
    modules,
    tests,
    userControls,
    records,
    ...(resources.length ? { resources } : {}),
  };
}

/**
 * Turn a VFS read into a project. An empty body is a new project; a thrown
 * read is not. Callers that treat a failure as `""` will parse a blank
 * project and then save it back over the real file.
 */
export function projectFromRead(
  outcome: { ok: true; text: string } | { ok: false; error: unknown },
): { ok: true; project: ProjectDoc } | { ok: false; message: string } {
  if (!outcome.ok) {
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    return { ok: false, message: message || "The project could not be read." };
  }
  try {
    return { ok: true, project: parseProject(outcome.text) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message };
  }
}

// ── Structural sharing (see form-model's shareForm) ─────────────────────────

function sameInfo(a: ProjectInfo, b: ProjectInfo): boolean {
  const { app: aa, ...ra } = a;
  const { app: ab, ...rb } = b;
  return sameRecord(ra, rb) && (aa === ab || sameAppSpec(aa, ab));
}

/** `next` with every part equal to `prev`'s replaced by `prev`'s object;
 *  `prev` itself when nothing changed. */
export function shareProject(prev: ProjectDoc, next: ProjectDoc): ProjectDoc {
  const project = sameInfo(prev.project, next.project) ? prev.project : next.project;
  const oldForms = new Map(prev.forms.map((f) => [f.id, f]));
  const formList = next.forms.map((f) => {
    const was = oldForms.get(f.id);
    if (!was) return f;
    const doc = shareForm(was.doc, f.doc);
    return doc === was.doc ? was : { id: f.id, doc };
  });
  const forms =
    formList.length === prev.forms.length && formList.every((f, i) => f === prev.forms[i])
      ? prev.forms
      : formList;
  const oldModules = new Map(prev.modules.map((m) => [m.id, m]));
  const moduleList = next.modules.map((m) => {
    const was = oldModules.get(m.id);
    return was && sameRecord(was, m) ? was : m;
  });
  const modules =
    moduleList.length === prev.modules.length && moduleList.every((m, i) => m === prev.modules[i])
      ? prev.modules
      : moduleList;
  const oldTests = new Map(prev.tests.map((t) => [t.id, t]));
  const testList = next.tests.map((t) => {
    const was = oldTests.get(t.id);
    return was && sameRecord(was, t) ? was : t;
  });
  const tests =
    testList.length === prev.tests.length && testList.every((t, i) => t === prev.tests[i])
      ? prev.tests
      : testList;
  const oldUnits = new Map(prev.userControls.map((u) => [u.id, u]));
  const unitList = next.userControls.map((u) => {
    const was = oldUnits.get(u.id);
    if (!was) return u;
    const doc = shareForm(was.doc, u.doc);
    return doc === was.doc ? was : { id: u.id, doc };
  });
  const userControls =
    unitList.length === prev.userControls.length &&
    unitList.every((u, i) => u === prev.userControls[i])
      ? prev.userControls
      : unitList;
  const oldRecords = new Map(prev.records.map((r) => [r.id, r]));
  const recordList = next.records.map((r) => {
    const was = oldRecords.get(r.id);
    return was && sameRecord(was, r) ? was : r;
  });
  const records =
    recordList.length === prev.records.length && recordList.every((r, i) => r === prev.records[i])
      ? prev.records
      : recordList;
  const oldResources = prev.resources ?? [];
  const newResources = next.resources ?? [];
  const resources =
    newResources.length === oldResources.length &&
    newResources.every(
      (r, i) =>
        r.name === oldResources[i]?.name &&
        r.base64 === oldResources[i]?.base64 &&
        r.text === oldResources[i]?.text,
    )
      ? prev.resources
      : next.resources;
  if (
    project === prev.project &&
    forms === prev.forms &&
    modules === prev.modules &&
    tests === prev.tests &&
    userControls === prev.userControls &&
    records === prev.records &&
    resources === prev.resources
  )
    return prev;
  return { ...next, project, forms, modules, tests, userControls, records, resources };
}
