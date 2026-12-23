// Project file reading and validation; live serialization remains in the model.
import type { WindowDoc } from "./form-read.ts";
import { blankForm, CLASS_NAME_RE, FormParseError, parseFormRecord } from "./form-read.ts";
import type { AppParam, ParamType } from "./params.ts";
import { PARAM_TYPES } from "./params.ts";
import type {
  AppCreate,
  AppCreditSpec,
  AppFileAction,
  AppFileMatch,
  AppEntry,
  AppEvent,
  AppKind,
  AppSpec,
  AppVerb,
  DocumentSpec,
  ModuleDoc,
  ProjectDoc,
  ProjectForm,
  ProjectInfo,
  ProjectResource,
} from "./project-model.ts";
import { CREDITS } from "../../system/apps/credits.ts";
import { readYaml } from "./project-yaml.ts";
import type { RecordUnit } from "./record-model.ts";
import { dataRecordName, parseRecordUnit } from "./record-model.ts";

/** The project format. A breaking change to the stored shape changes this
 * number; the parser refuses every other one (it never branches on it).
 * Optional text resources are a compatible spelling of resource bytes. */
export const PROJECT_VERSION = 14 as const;

/** What opening a file of another format says. */
export const WRONG_VERSION =
  "This project was made by a different version of Wrench and can't be opened.";

/** The startup object that runs `Main.run()` from a module instead of
 *  showing a form. Form ids start `f_`, so this can never be one. */
export const STARTUP_MAIN = "Main.run()";

export const APP_KINDS: readonly AppKind[] = ["app", "terminal", "wallpaper", "saver"];

/** The formats a made document app may export (the document menu's
 *  catalogue, less PNG: an image answer needs bytes, G7.6). The program's
 *  `Exports.<format>(value)` answers each as text. */
export const EXPORT_FORMATS = ["pdf", "md", "txt", "html", "csv", "svg"] as const;

export const FORM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Why a document block cannot be stored, or null. */
export function documentSpecProblem(
  doc: Omit<DocumentSpec, "content"> & { content: string },
): string | null {
  if (!FORM_NAME_RE.test(doc.form)) return "A document app needs its document form.";
  if (!doc.label.trim() || /[/\\]/.test(doc.label) || doc.label === "." || doc.label === "..")
    return "A document app needs a name for its folders, with no slashes.";
  if (doc.content !== "text" && doc.content !== "json" && doc.content !== "view")
    return `"${doc.content}" is not a kind of content: use text, json or view.`;
  if (doc.content === "view") {
    if (doc.type || doc.share || doc.exports.length)
      return "A document app that only views files never writes them: it has no file type, Export or YoreLink.";
    return null;
  }
  if (!TYPE_RE.test(doc.type)) return `"${doc.type}" is not a file type.`;
  for (const e of doc.exports)
    if (!(EXPORT_FORMATS as readonly string[]).includes(e))
      return `"${e}" is not an export format: use ${EXPORT_FORMATS.join(", ")}.`;
  return null;
}

export const NAME_RE = /^[a-z][A-Za-z0-9_]*$/;

export const DEFAULT_APP_SPEC: AppSpec = {
  kind: "app",
  scheme: "",
  opens: [],
  openExts: [],
  openWithExts: [],
  fileActions: [],
  creates: [],
  packages: [],
  launch: "raise",
  closeToTray: false,
  verbs: [],
  events: [],
  document: null,
  credits: [],
  entries: [],
};

/** A credit's text fields, in the order they are stored. */
export const CREDIT_TEXT_FIELDS = [
  "name",
  "version",
  "description",
  "license",
  "copyright",
  "url",
  "sourceUrl",
  "note",
  "licenseText",
] as const;

/** Why a credit cannot be stored, or null. */
function creditProblem(credit: AppCreditSpec): string | null {
  if (typeof credit === "string")
    return Object.hasOwn(CREDITS, credit)
      ? null
      : `"${credit}" is not in the credits catalog: write the credit out, with its name and license.`;
  if (!credit.name.trim()) return "A credit needs the component's name.";
  if (!credit.license.trim()) return `The credit for ${credit.name} needs its license.`;
  for (const file of credit.licenseFiles ?? [])
    if (!isResourceName(file))
      return `"${file}" is not a license file (a path from the desktop's root, like vendor/lib/LICENSE).`;
  return null;
}

/** A registry id an entry may have. */
export const APP_ID_RE = /^[a-z][a-z0-9-]*$/;

/** A URL scheme a made app may claim: RFC 3986's shape, lowercase. */
export const SCHEME_RE = /^[a-z][a-z0-9+.-]*$/;

/** A VFS type code or a file extension. */
export const TYPE_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Why `spec` cannot be stored, or null. */
export function appSpecProblem(spec: AppSpec): string | null {
  if (spec.kind !== "app" && spec.document)
    return "A document app opens its files in windows: its Type must be App.";
  if (spec.scheme && !SCHEME_RE.test(spec.scheme))
    return `"${spec.scheme}" is not a URL scheme (a letter, then letters, digits, + . or -).`;
  for (const t of spec.opens) if (!TYPE_RE.test(t)) return `"${t}" is not a file type.`;
  for (const e of [...spec.openExts, ...spec.openWithExts])
    if (!TYPE_RE.test(e) || e.startsWith(".")) return `"${e}" is not a file extension.`;
  const actionIds = new Set<string>();
  for (const a of spec.fileActions) {
    if (!APP_ID_RE.test(a.id))
      return `"${a.id}" is not a file action id (lowercase letters, digits and -).`;
    if (actionIds.has(a.id)) return `Two file actions are named "${a.id}".`;
    actionIds.add(a.id);
    if (!a.label.trim()) return `The file action "${a.id}" needs a label.`;
    if (!a.match.length) return `The file action "${a.id}" needs the files it is offered on.`;
    for (const m of a.match) {
      if (m.type === undefined && m.ext === undefined && m.under === undefined)
        return `The file action "${a.id}" matches every file: give a type, ext or under.`;
      if (m.type !== undefined && !TYPE_RE.test(m.type)) return `"${m.type}" is not a file type.`;
      for (const e of m.ext ?? [])
        if (!TYPE_RE.test(e) || e.startsWith(".")) return `"${e}" is not a file extension.`;
      for (const u of m.under ?? [])
        if (!u.startsWith("/")) return `"${u}" is not a folder (an absolute path).`;
    }
  }
  for (const c of spec.creates) {
    if (!c.label.trim()) return "A New ▸ row needs a label.";
    if (!TYPE_RE.test(c.type)) return `"${c.type}" is not a file type.`;
    if (!c.defaultName.trim()) return `"${c.label}" needs a file name.`;
  }
  for (const p of spec.packages) if (!TYPE_RE.test(p)) return `"${p}" is not a package id.`;
  if (spec.document) {
    const problem = documentSpecProblem(spec.document);
    if (problem) return problem;
    if (spec.document.content === "view" && !spec.openExts.length && !spec.openWithExts.length)
      return "A document app that only views files needs their extensions (Manifest ▸ Opens files).";
    // A shared document's invite is a link in the app's own scheme, so
    // opening it opens the app.
    if (spec.document.share && !spec.scheme)
      return "A shared document app needs a URL scheme (App ▸ Scheme): its invites open with it.";
  }
  for (const credit of spec.credits) {
    const problem = creditProblem(credit);
    if (problem) return problem;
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
  const oneOrMore = (v: unknown, where: string): string[] | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "string") return [v];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
      throw new FormParseError(`${where} must be a string or a list of strings.`);
    return v as string[];
  };
  const matcher = (m: unknown, where: string): AppFileMatch => {
    if (!isRecord(m)) throw new FormParseError(`${where} must be a mapping.`);
    const ext = oneOrMore(m.ext, `${where}.ext`);
    const under = oneOrMore(m.under, `${where}.under`);
    return {
      ...(m.type !== undefined ? { type: str(m.type, `${where}.type`) } : {}),
      ...(ext ? { ext } : {}),
      ...(under ? { under } : {}),
    };
  };
  const rawActions = raw.fileActions ?? [];
  if (!Array.isArray(rawActions)) throw new FormParseError(`${at}.fileActions must be a list.`);
  const fileActions = rawActions.map((a: unknown, i): AppFileAction => {
    const where = `${at}.fileActions[${String(i)}]`;
    if (!isRecord(a)) throw new FormParseError(`${where} must be a mapping.`);
    const match = Array.isArray(a.match)
      ? a.match.map((m: unknown, j) => matcher(m, `${where}.match[${String(j)}]`))
      : [matcher(a.match, `${where}.match`)];
    return {
      id: str(a.id, `${where}.id`),
      label: str(a.label, `${where}.label`),
      icon: a.icon === undefined ? "" : str(a.icon, `${where}.icon`),
      match,
      ...(a.background !== undefined && booleanValue(a.background, `${where}.background`)
        ? { background: true as const }
        : {}),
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
    if (content !== "text" && content !== "json" && content !== "view")
      throw new FormParseError(`${where}.content must be text, json or view.`);
    document = {
      form: str(d.form, `${where}.form`),
      label: str(d.label, `${where}.label`),
      type: content === "view" && d.type === undefined ? "" : str(d.type, `${where}.type`),
      icon: d.icon === undefined ? "" : str(d.icon, `${where}.icon`),
      content,
      share: d.share === true,
      exports: [...new Set(exports as string[])],
    };
  }
  const rawCredits = raw.credits ?? [];
  if (!Array.isArray(rawCredits)) throw new FormParseError(`${at}.credits must be a list.`);
  const credits = rawCredits.map((c: unknown, i): AppCreditSpec => {
    const where = `${at}.credits[${String(i)}]`;
    if (typeof c === "string") return c;
    if (!isRecord(c)) throw new FormParseError(`${where} must be a catalog name or a mapping.`);
    const text: { [K in (typeof CREDIT_TEXT_FIELDS)[number]]?: string } = {};
    for (const key of CREDIT_TEXT_FIELDS)
      if (c[key] !== undefined) text[key] = str(c[key], `${where}.${key}`);
    const files = oneOrMore(c.licenseFiles, `${where}.licenseFiles`);
    return {
      ...text,
      name: str(c.name, `${where}.name`),
      license: str(c.license, `${where}.license`),
      ...(files ? { licenseFiles: files } : {}),
    };
  });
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
    openWithExts: strings("openWithExts"),
    fileActions,
    creates,
    packages: strings("packages"),
    launch,
    closeToTray: raw.closeToTray === true,
    verbs,
    events,
    document,
    credits,
    entries,
  };
  const problem = appSpecProblem(spec);
  if (problem) throw new FormParseError(`${at}: ${problem}`);
  return spec;
}

/** Whether `name` is a resource path a project may hold: relative, its
 *  parts separated by "/", none empty, `.` or `..`, and no backslash. */
export function isResourceName(name: string): boolean {
  const parts = name.split("/");
  return (
    !!name && !name.includes("\\") && parts.every((part) => !!part && part !== "." && part !== "..")
  );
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

/** A new UserControl's class shell. */
export function userControlCode(name: string): string {
  return `class ${name} is UserControl {\n}\n`;
}

/** The size a new UserControl's surface starts at. */
export const USER_CONTROL_SIZE = { width: 160, height: 40 } as const;

export function parseUserControlRecord(raw: Record<string, unknown>, at: string): WindowDoc {
  const spec = raw.control;
  if (!isRecord(spec)) throw new FormParseError(`${at}control must be an object.`);
  const name = str(spec.name, `${at}control.name`);
  return parseFormRecord(
    {
      window: {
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

export function resolveDefaultTarget(info: ProjectInfo): ProjectInfo {
  const entry =
    info.app.entries.find((item) => item.id === info.defaultTarget) ?? info.app.entries[0];
  return {
    ...info,
    defaultTarget: entry?.id ?? "",
    startup: entry?.startup ?? info.startup,
    app: { ...info.app, kind: entry?.kind ?? "app" },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown, what: string): string {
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
  const rawForms = raw.windows ?? [];
  const rawModules = raw.modules ?? [];
  const rawResources = raw.resources ?? [];
  if (!Array.isArray(rawForms)) throw new FormParseError("windows must be an array.");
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
    const at = `windows[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`windows[${String(i)}] must be an object.`);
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
