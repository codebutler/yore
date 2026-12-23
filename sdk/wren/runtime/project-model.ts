import { defined as checkedInvariant } from "../invariants.ts";
import {
  CREDIT_TEXT_FIELDS,
  DEFAULT_APP_SPEC,
  PROJECT_VERSION,
  STARTUP_MAIN,
  USER_CONTROL_SIZE,
  blankProject,
  moduleCode,
  parseProject,
  resolveDefaultTarget,
  testCode,
  userControlCode,
} from "./project-read.ts";
export {
  APP_KINDS,
  CREDIT_TEXT_FIELDS,
  DEFAULT_APP_SPEC,
  EXPORT_FORMATS,
  PROJECT_VERSION,
  SCHEME_RE,
  STARTUP_MAIN,
  USER_CONTROL_SIZE,
  WRONG_VERSION,
  appSpecProblem,
  blankProject,
  documentSpecProblem,
  isResourceName,
  moduleCode,
  parseAppSpec,
  parseProject,
  parseProjectResources,
  resolveDefaultTarget,
  testCode,
  userControlCode,
} from "./project-read.ts";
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

import type { AppCredit } from "../../system/apps.ts";
import type { TypingLevel } from "../language/types.ts";
import { findClass, outline, renameFormClass } from "./code-model.ts";
import {
  USER_CONTROL_ICONS,
  blankForm,
  defaultCode,
  formRecord,
  sameRecord,
  shareForm,
  surfaceRecord,
  userControlIcon,
  validateClassName,
  type WindowDoc,
  type ProjectNames,
} from "./form-model.ts";
import { type AppParam, type ParamType } from "./params.ts";
import { basesSource, preludeForms } from "./prelude.ts";
import { writeYaml, type YamlRecord, type YamlValue } from "./project-yaml.ts";
import {
  dataRecordName,
  recordNameShape,
  recordRecord,
  type RecordField,
  type RecordRule,
  type RecordUnit,
} from "./record-model.ts";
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

/** Which files a file action is offered on: every field given must hold
 *  (a VFS type, one of the extensions, inside one of the folders). The
 *  registry's matcher, as native manifests write it. */
export interface AppFileMatch {
  readonly type?: string;
  /** Extensions, no dot. */
  readonly ext?: readonly string[];
  /** Absolute folders. */
  readonly under?: readonly string[];
}

/** A row a made app adds to a file's right-click menu (the registry's
 *  `fileActions`, as native manifests declare them): choosing it starts the
 *  app and hands the program the action and the file (Program.onFileAction). */
export interface AppFileAction {
  /** What Program.onFileAction is told (`e.action`). */
  readonly id: string;
  readonly label: string;
  /** A pixel icon's name; "" = none. */
  readonly icon: string;
  /** The files it is offered on: any of these matchers. */
  readonly match: readonly AppFileMatch[];
  /** Chosen while the app is not running, it runs in the background: the
   *  program starts without its startup object (no window, no Open dialog),
   *  hears the action, and ends once its handler is done and no window it
   *  opened is left. A module subscribes `Program.onFileAction` as the
   *  program loads. Absent: the app starts as a launch does. */
  readonly background?: true;
}

/** What a made app declares to the system (the registry row's optional
 *  fields, stamped onto the made app's record by Make App so the desktop
 *  offers them without loading the runtime). Every field has a default,
 *  and a project with all of them writes no `app:` block. */
/** What a made app is to the desktop: an app in windows, a wallpaper behind
 *  the windows, or a screensaver the idle timer starts. */
export type AppKind = "app" | "terminal" | "wallpaper" | "saver";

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
  /** Extensions it can open but is not the default for: it is offered for
   *  them in Open With only (the registry's `secondaryOpens`). */
  readonly openWithExts: readonly string[];
  /** Rows it adds to matching files' right-click menus. */
  readonly fileActions: readonly AppFileAction[];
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
  /** The components it is built on, shown in its About dialog. */
  readonly credits: readonly AppCreditSpec[];
  /** The apps one project registers as when it ships with the desktop (a
   *  wallpaper on the desktop and the same project in a window): each its own id,
   *  kind and Start-menu place, each started at its own form. Empty: the
   *  project is one app. The claims above (scheme, file types, New ▸ rows,
   *  packages, verbs, events) are its first `app` entry's. */
  readonly entries: readonly AppEntry[];
}

/** One credit: a component's name in the desktop's own catalog
 *  (sdk/system/apps/credits.ts: its notice and licence files), or the credit
 *  itself, with a native manifest's fields. */
export type AppCreditSpec = string | AppCredit;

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

/** What a document is to its form: its file's content as text or JSON, or a
 *  file the form only views (it reads the file itself, by its path). */
export type DocumentContent = "text" | "json" | "view";

/** The app's `document` block (Project Properties ▸ App ▸ Document). */
export interface DocumentSpec {
  /** The form whose copies are the document windows (its id, as the
   *  startup object is: a rename leaves it pointing at the same form). */
  readonly form: string;
  /** Names the Documents folder's `<label>` folder (where its files are
   *  saved) and the recent-files list. */
  readonly label: string;
  /** The VFS record type of its files (the app opens it). "" for content
   *  `view`: its files are the ones the app opens by extension (`openExts`
   *  and `openWithExts`). */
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

/** The extensions of the files a view-only document app shows: the ones it
 *  opens and the ones it is offered for in Open With. Empty for an app that
 *  makes its documents. */
export function viewedExts(spec: AppSpec): readonly string[] {
  if (spec.document?.content !== "view") return [];
  return [...new Set([...spec.openExts, ...spec.openWithExts])];
}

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

/** A file action as stored: one matcher is a mapping, several a list. */
export function fileActionRecord(action: AppFileAction): YamlRecord {
  const matcher = (m: AppFileMatch): YamlRecord => ({
    ...(m.type !== undefined ? { type: m.type } : {}),
    ...(m.ext !== undefined ? { ext: m.ext.length === 1 ? (m.ext[0] ?? "") : [...m.ext] } : {}),
    ...(m.under !== undefined
      ? { under: m.under.length === 1 ? (m.under[0] ?? "") : [...m.under] }
      : {}),
  });
  const [only] = action.match;
  return {
    id: action.id,
    label: action.label,
    ...(action.icon ? { icon: action.icon } : {}),
    match: action.match.length === 1 && only ? matcher(only) : action.match.map(matcher),
    ...(action.background ? { background: true } : {}),
  };
}

/** A credit as stored: its set fields, in one order. */
function creditRecord(credit: AppCreditSpec): string | YamlRecord {
  if (typeof credit === "string") return credit;
  const out: { [key: string]: YamlValue } = {};
  for (const key of CREDIT_TEXT_FIELDS) if (credit[key]) out[key] = credit[key];
  if (credit.licenseFiles?.length) out.licenseFiles = [...credit.licenseFiles];
  return out;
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
  if (spec.openWithExts.length) out.openWithExts = [...spec.openWithExts];
  if (spec.fileActions.length) out.fileActions = spec.fileActions.map(fileActionRecord);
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
      ...(d.type ? { type: d.type } : {}),
      ...(d.icon ? { icon: d.icon } : {}),
      ...(d.content !== "text" ? { content: d.content } : {}),
      ...(d.share ? { share: true } : {}),
      ...(d.exports.length ? { exports: [...d.exports] } : {}),
    };
  }
  if (spec.credits.length) out.credits = spec.credits.map(creditRecord);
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

export interface ProjectForm {
  readonly id: string;
  readonly doc: WindowDoc;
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

/** Read embedded resource bytes for Program.resource and project Help. */
export function projectResource(p: ProjectDoc, name: string): Uint8Array | null {
  const resource = p.resources?.find((entry) => entry.name === name);
  if (!resource) return null;
  if (resource.text !== undefined) return new TextEncoder().encode(resource.text);
  return Uint8Array.from(atob(resource.base64), (character) => character.charCodeAt(0));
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

/** A UserControl as the file writes it: its surface's own `control` spec
 *  (name, size, the surface's handlers), its controls, its tray and its code. It has
 *  no Text, menus or window switches. In memory it is a WindowDoc, so the
 *  designer edits it with a form's store; those fields keep their defaults. */
export function userControlRecord(doc: WindowDoc): YamlRecord {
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

/** A one-form app starter with a visible window run target. */
export function formAppProject(): ProjectDoc {
  const base = blankProject();
  return {
    ...base,
    project: {
      ...base.project,
      defaultTarget: "window-app",
      app: {
        ...base.project.app,
        entries: [
          {
            id: "window-app",
            label: "Window App",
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
  const form = checkedInvariant(base.forms[0], "required base.forms[0]");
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
            name: "DocumentWindow",
            text: "Document",
            width: 640,
            height: 480,
            handlers: { Load: "windowLoad" },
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
              // wren-name-ok: the TextArea's Input event, not the Input widget
              handlers: { Input: "editorInput" },
              props: { widthSizing: "fill", heightSizing: "fill" },
            },
          ],
          code: [
            'import "gui/toolkit" for Window, WindowLoadEvent, TextArea, TextControlInputEvent',
            'import "gui/document" for DocumentChange',
            "",
            "class DocumentWindow is Window {",
            "  windowLoad(e as WindowLoadEvent) {",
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

export function replaceForm(p: ProjectDoc, id: string, doc: WindowDoc): ProjectDoc {
  const forms = p.forms.map((f) => {
    if (f.id !== id || f.doc === doc) return f;
    return { id, doc };
  });
  return forms.some((form, index) => form !== p.forms[index]) ? { ...p, forms } : p;
}

export function addForm(p: ProjectDoc, id = newFormId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Window");
  const base = blankForm();
  const doc: WindowDoc = {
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
  const icon =
    USER_CONTROL_ICONS.find((i) => !worn.has(i)) ??
    checkedInvariant(USER_CONTROL_ICONS[0], "required USER_CONTROL_ICONS[0]");
  const doc: WindowDoc = {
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
  /** The generated lines before the first unit: the UserControls' and forms' base classes. */
  readonly prefixLines: number;
}

/** The UserControls' and forms' generated base classes, then every module, then every form,
 *  as one Wren text: one compile, so any file can name a class another
 *  declares (a separate compile per file could not see a class declared by
 *  a later one), and a form's or UserControl's tray and bound rows — in its base class —
 *  can name a module's class. Each unit starts on a fresh line and keeps
 *  its own line numbers through `locateLine`. */
export function projectSource(p: ProjectDoc): ProjectSource {
  const parts: string[] = [];
  const units: SourceUnit[] = [];
  let line = 1;
  const bases = basesSource(preludeForms(p.forms), preludeForms(p.userControls));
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
  if (!units.length || line < checkedInvariant(units[0], "required units[0]").startLine)
    return null;
  for (const unit of units)
    if (line < unit.startLine + unit.lineCount) return { unit, line: line - unit.startLine + 1 };
  const last = checkedInvariant(units[units.length - 1], "required units[units.length - 1]");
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
    windows: p.forms.map((f) => ({ id: f.id, ...formRecord(f.doc) })),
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
        r.base64 === oldResources[i].base64 &&
        r.text === oldResources[i].text,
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
