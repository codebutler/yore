// Wrench project model — pure, bun-tested, no DOM/VFS at load.
//
// The `.wrench` file IS the project (one userFS record, so multi-form never
// collides with one-window-per-inode):
//
//   version: 8
//   project:
//     name: Tip Calculator
//     description: ""
//     startup: f_1
//   forms:
//     - id: f_1
//       form: { … }            (form-model's form record, block style)
//       controls: [ … ]
//       menus: []
//       code: |
//         class Form1 is Form {
//         }
//   modules:
//     - id: m_1
//       name: Module1
//       code: |
//         class Module1 {
//         }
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
// rename checks against. Controls and menu items belong to their form (M2):
// each is a getter on the form's run class, unique on that form only.

import { findClass, outline, renameFormClass } from "./code-model.ts";
import { readYaml, writeYaml } from "./project-yaml.ts";
import {
  FormParseError,
  CLASS_NAME_RE,
  blankForm,
  defaultCode,
  formRecord,
  parseFormRecord,
  sameRecord,
  shareForm,
  type FormDoc,
  type ProjectNames,
  validateClassName,
} from "./form-model.ts";

/** The project format. A change to the stored shape changes this number; the
 *  parser refuses every other one (it never branches on it). */
export const PROJECT_VERSION = 8 as const;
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
  /** A form id, or STARTUP_MAIN. */
  readonly startup: string;
  /** The made app's icon (F10): a bare icon name; "" = Wrench's own. */
  readonly icon: string;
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

export interface ProjectDoc {
  readonly version: typeof PROJECT_VERSION;
  readonly project: ProjectInfo;
  readonly forms: readonly ProjectForm[];
  readonly modules: readonly ModuleDoc[];
}

function randomId(prefix: string): string {
  return prefix + Math.random().toString(36).slice(2, 10);
}
export const newFormId = () => randomId("f_");
export const newModuleId = () => randomId("m_");

export function moduleCode(name: string): string {
  return `class ${name} {\n}\n`;
}

/** A new project: one blank Form1, which is the startup object. */
export function blankProject(formId = "f_1"): ProjectDoc {
  return {
    version: PROJECT_VERSION,
    project: { name: "", description: "", startup: formId, icon: "" },
    forms: [{ id: formId, doc: blankForm() }],
    modules: [],
  };
}

/** A new project with no forms: one module whose `Main.run()` builds its
 *  window in code, the startup object. */
export function codeOnlyProject(moduleId = "m_main"): ProjectDoc {
  return {
    version: PROJECT_VERSION,
    project: { name: "", description: "", startup: STARTUP_MAIN, icon: "" },
    forms: [],
    modules: [
      {
        id: moduleId,
        name: MAIN_CLASS,
        code: [
          "// The program starts here. It builds its window in code; it runs",
          "// until the window closes (or Program.end()).",
          'import "gui/toolkit" for Window, Column, Label',
          "",
          "class Main {",
          "  static run() {",
          '    Window.new().title("Program").setBodySize(320, 120).children([',
          '      Column.new().p(16).children([Label.new("Hello from code.")])',
          "    ]).show()",
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
  };
}

// ── Lookup ────────────────────────────────────────────────────────────────

export function formById(p: ProjectDoc, id: string): ProjectForm | undefined {
  return p.forms.find((f) => f.id === id);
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
  return out;
}

/** Every name in the project (for picking a free `FormN` / `ModuleN`). */
function allNames(p: ProjectDoc): Set<string> {
  return new Set(projectNames(p).keys());
}

function freeName(p: ProjectDoc, prefix: string): string {
  const taken = allNames(p);
  for (let n = 1; ; n++) if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`;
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
  let changed = false;
  const forms = p.forms.map((f) => {
    if (f.id !== id || f.doc === doc) return f;
    changed = true;
    return { id, doc };
  });
  return changed ? { ...p, forms } : p;
}

export function addForm(p: ProjectDoc, id = newFormId()): { project: ProjectDoc; id: string } {
  const name = freeName(p, "Form");
  const base = blankForm();
  const doc: FormDoc = {
    ...base,
    form: { ...base.form, name, text: name },
    code: defaultCode(name),
  };
  return { project: { ...p, forms: [...p.forms, { id, doc }] }, id };
}

/** Removing the startup form moves the startup to the first form left, or to
 *  `Main.run()` when none is. */
export function removeForm(p: ProjectDoc, id: string): ProjectDoc {
  const forms = p.forms.filter((f) => f.id !== id);
  if (forms.length === p.forms.length) return p;
  const startup = p.project.startup === id ? (forms[0]?.id ?? STARTUP_MAIN) : p.project.startup;
  return { ...p, forms, project: { ...p.project, startup } };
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
  let changed = false;
  const modules = p.modules.map((m) => {
    if (m.id !== id) return m;
    const next = { ...m, ...change };
    if (next.name === m.name && next.code === m.code) return m;
    changed = true;
    return next;
  });
  return changed ? { ...p, modules } : p;
}

export function setProjectInfo(p: ProjectDoc, info: Partial<ProjectInfo>): ProjectDoc {
  const next = { ...p.project, ...info };
  if (
    next.name === p.project.name &&
    next.description === p.project.description &&
    next.startup === p.project.startup &&
    next.icon === p.project.icon
  )
    return p;
  return { ...p, project: next };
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
  readonly kind: "form" | "module";
  readonly name: string;
  /** The unit's first line in the combined source (1-based). */
  readonly startLine: number;
  readonly lineCount: number;
}

export interface ProjectSource {
  readonly source: string;
  readonly units: readonly SourceUnit[];
}

/** Every module, then every form, as one Wren text: one compile, so any file
 *  can name a class another declares (a separate compile per file could not
 *  see a class declared by a later one). Each unit starts on a fresh line and
 *  keeps its own line numbers through `locateLine`. */
export function projectSource(p: ProjectDoc): ProjectSource {
  const parts: string[] = [];
  const units: SourceUnit[] = [];
  let line = 1;
  const add = (id: string, kind: SourceUnit["kind"], name: string, code: string) => {
    const text = code.endsWith("\n") ? code : code + "\n";
    const lineCount = text.split("\n").length - 1;
    units.push({ id, kind, name, startLine: line, lineCount });
    parts.push(text);
    line += lineCount;
  };
  for (const m of p.modules) add(m.id, "module", m.name, m.code);
  for (const f of p.forms) add(f.id, "form", f.doc.form.name, f.doc.code);
  return { source: parts.join(""), units };
}

/** A combined-source line back in its unit's own numbering. A line past the
 *  last unit (an unterminated string running off the end) lands on the last
 *  unit's last line. */
export function locateLine(
  units: readonly SourceUnit[],
  line: number,
): { unit: SourceUnit; line: number } | null {
  if (!units.length || line < 1) return null;
  for (const unit of units)
    if (line < unit.startLine + unit.lineCount) return { unit, line: line - unit.startLine + 1 };
  const last = units[units.length - 1]!;
  return { unit: last, line: Math.max(1, last.lineCount) };
}

// ── Serialization ─────────────────────────────────────────────────────────

export function serializeProject(p: ProjectDoc): string {
  const ordered = {
    version: p.version,
    project: {
      name: p.project.name,
      description: p.project.description,
      startup: p.project.startup,
      ...(p.project.icon ? { icon: p.project.icon } : {}),
    },
    forms: p.forms.map((f) => ({ id: f.id, ...formRecord(f.doc) })),
    modules: p.modules.map((m) => ({ id: m.id, name: m.name, code: m.code })),
  };
  return writeYaml(ordered);
}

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
  const rawForms = raw.forms ?? [];
  const rawModules = raw.modules ?? [];
  if (!Array.isArray(rawForms)) throw new FormParseError("forms must be an array.");
  if (!Array.isArray(rawModules)) throw new FormParseError("modules must be an array.");
  const forms: ProjectForm[] = rawForms.map((entry: unknown, i) => {
    const at = `forms[${i}].`;
    if (!isRecord(entry)) throw new FormParseError(`forms[${i}] must be an object.`);
    const doc = parseFormRecord(entry, at);
    return { id: str(entry.id, `${at}id`), doc };
  });
  const modules: ModuleDoc[] = rawModules.map((entry: unknown, i) => {
    const at = `modules[${i}]`;
    if (!isRecord(entry)) throw new FormParseError(`${at} must be an object.`);
    const name = str(entry.name, `${at}.name`);
    if (!CLASS_NAME_RE.test(name))
      throw new FormParseError(`${at}.name "${name}" is not a valid name.`);
    return {
      id: str(entry.id, `${at}.id`),
      name,
      code: entry.code === undefined ? moduleCode(name) : str(entry.code, `${at}.code`),
    };
  });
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
    for (const m of f.doc.menus) claim(ids, m.id, "have the id");
    // Controls and menu items are the form's run class's getters: one name
    // each on their form (another form may reuse it). A YoreLink merge may
    // briefly hold two (the host renames one); a file never does.
    const own = new Set<string>();
    for (const o of [...f.doc.controls, ...f.doc.menus])
      if (o.name) claim(own, o.name, `on ${f.doc.form.name} are named`);
  }
  for (const m of modules) {
    claim(ids, m.id, "have the id");
    claim(names, m.name, "are named");
  }
  const startup = typeof info.startup === "string" ? info.startup : "";
  const project: ProjectInfo = {
    name: typeof info.name === "string" ? info.name : "",
    description: typeof info.description === "string" ? info.description : "",
    // A startup naming no form falls back to the first form (or Main.run()).
    startup:
      startup === STARTUP_MAIN || forms.some((f) => f.id === startup)
        ? startup
        : (forms[0]?.id ?? STARTUP_MAIN),
    icon: typeof info.icon === "string" ? info.icon : "",
  };
  return { version: PROJECT_VERSION, project, forms, modules };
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

/** `next` with every part equal to `prev`'s replaced by `prev`'s object;
 *  `prev` itself when nothing changed. */
export function shareProject(prev: ProjectDoc, next: ProjectDoc): ProjectDoc {
  const project = sameRecord(prev.project, next.project) ? prev.project : next.project;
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
  if (project === prev.project && forms === prev.forms && modules === prev.modules) return prev;
  return { ...next, project, forms, modules };
}
