// Help's unified API reference: the Contents subtree, the Index rows, the
// cross-links and every page's markdown, from the generated catalog
// (reference-catalog.ts), in the reader's language — TypeScript or Wren.
//
// One page per public module and one per class or interface, in the tree's
// own shape (std, gui, system, net, lib, wren → module → class). A member
// only one language has is shown in both, with a note saying so; nothing is
// hidden because the other language lacks it.
//
// Pure: catalog in, markdown out — no DOM, no fetch — so it imports cleanly
// under `bun test`.

import { itemAt } from "../../sdk/std/array.ts";
import {
  examplesFor,
  type NotInWren,
  type RefClass,
  type RefMember,
  type RefMemberKind,
  type RefModule,
  type ReferenceCatalog,
  type ReferenceLanguage,
} from "./reference-catalog.ts";

export const REFERENCE_ROOT = "grp:ref";
export const REFERENCE_OVERVIEW = "ref";

export interface RefOutlineNode {
  id: string;
  label: string;
  leafIcon?: string;
  children?: RefOutlineNode[];
}

export interface RefIndexEntry {
  readonly label: string;
  readonly value: string;
}

/** Page value of a module, or of a class in it. */
export function refValue(moduleId: string, classKey?: string): string {
  return classKey ? `ref:${moduleId}:${classKey}` : `ref:${moduleId}`;
}

/** `{ module, cls }` of a reference page value, or null. */
export function parseRefValue(value: string): { module: string; cls: string | null } | null {
  const m = /^ref:([^:]+)(?::(.+))?$/.exec(value);
  if (!m) return null;
  const module = itemAt(m, 1);
  if (module === undefined) return null;
  return { module, cls: itemAt(m, 2) ?? null };
}

export const LANGUAGE_LABELS: Record<ReferenceLanguage, string> = {
  ts: "TypeScript",
  wren: "Wren",
};

const modulesOf = (catalog: ReferenceCatalog) => catalog.areas.flatMap((a) => a.modules);

export function findModule(catalog: ReferenceCatalog, id: string): RefModule | null {
  return modulesOf(catalog).find((m) => m.id === id) ?? null;
}

/** A class's name in `lang`, else its other name. */
export function className(c: RefClass, lang: ReferenceLanguage): string {
  const name = (lang === "wren" ? c.wren?.name : c.ts?.name) ?? c.ts?.name ?? c.wren?.name;
  if (name === undefined) throw new Error(`Reference class ${c.key} has no language side`);
  return name;
}

/** Classes and interfaces get their own page; a type alias or enum with no
 *  fields is shown on its module's page. */
export function hasPage(c: RefClass): boolean {
  return c.kind === "class" || c.kind === "interface" || c.members.length > 0 || c.wren != null;
}

// ── Contents ─────────────────────────────────────────────────────────────

/** Past this many pages a module's classes and interfaces get a branch each. */
const GROUP_OVER = 24;

export function referenceOutline(
  catalog: ReferenceCatalog,
  lang: ReferenceLanguage,
): RefOutlineNode {
  const moduleNode = (m: RefModule): RefOutlineNode => {
    const pages = m.classes.filter(hasPage);
    if (!pages.length) return { id: refValue(m.id), label: m.title };
    const leaf = (c: RefClass) => ({ id: refValue(m.id, c.key), label: className(c, lang) });
    const sorted = [...pages].sort((a, b) => className(a, lang).localeCompare(className(b, lang)));
    const children: RefOutlineNode[] = [{ id: refValue(m.id), label: "Overview" }];
    if (sorted.length > GROUP_OVER) {
      const classes = sorted.filter((c) => c.kind === "class");
      const types = sorted.filter((c) => c.kind !== "class");
      if (classes.length)
        children.push({
          id: `grp:ref:${m.id}:classes`,
          label: "Classes",
          children: classes.map(leaf),
        });
      if (types.length)
        children.push({
          id: `grp:ref:${m.id}:types`,
          label: lang === "wren" ? "Values and records" : "Interfaces and types",
          children: types.map(leaf),
        });
    } else children.push(...sorted.map(leaf));
    return { id: `grp:ref:${m.id}`, label: m.title, children };
  };
  return {
    id: REFERENCE_ROOT,
    label: "API Reference",
    children: [
      { id: REFERENCE_OVERVIEW, label: "Overview" },
      ...catalog.areas.map((a) => ({
        id: `grp:ref-area:${a.id}`,
        label: a.label,
        children: a.modules.map(moduleNode),
      })),
    ],
  };
}

// ── Index, cross-links, class lookup ────────────────────────────────────

/** Every module, class and member, in both spellings where they differ:
 *  `getAppValue (prefs)` and `Prefs.get` land on the same page. */
export function referenceIndexEntries(catalog: ReferenceCatalog): RefIndexEntry[] {
  const out: RefIndexEntry[] = [];
  for (const m of modulesOf(catalog)) {
    const mv = refValue(m.id);
    out.push({ label: `${m.id} (module)`, value: mv });
    if (m.service) out.push({ label: m.service, value: mv });
    for (const x of m.members) {
      if (x.ts) out.push({ label: `${x.ts.name} (${m.id})`, value: mv });
      if (x.wren)
        out.push({
          label: `${String(m.service ?? x.wren.signatures[0]?.split(".")[0])}.${x.wren.name}`,
          value: mv,
        });
    }
    for (const c of m.classes) {
      const cv = hasPage(c) ? refValue(m.id, c.key) : mv;
      const names = new Set([c.ts?.name, c.wren?.name].filter((n): n is string => !!n));
      for (const n of names) out.push({ label: n, value: cv });
      for (const x of c.members) {
        const tsName = x.ts?.name === "constructor" ? null : x.ts?.name;
        for (const n of new Set([tsName, x.wren?.name].filter((n): n is string => !!n)))
          out.push({ label: `${n} (${className(c, x.ts ? "ts" : "wren")})`, value: cv });
      }
    }
  }
  return out;
}

const LINK_STOPWORDS = new Set([
  "show",
  "hide",
  "create",
  "start",
  "stop",
  "open",
  "close",
  "load",
  "save",
  "update",
  "remove",
  "render",
  "reset",
  "init",
  "mount",
  "list",
  "text",
]);

/** Inline-code token → page: class names (both spellings), modules by id
 *  and file, and module functions whose name is unique and API-shaped. */
export function referenceLinkMap(catalog: ReferenceCatalog): Map<string, string> {
  const map = new Map<string, string>();
  const classCount = new Map<string, number>();
  const fnCount = new Map<string, number>();
  for (const m of modulesOf(catalog)) {
    for (const c of m.classes)
      for (const n of new Set([c.ts?.name, c.wren?.name]))
        if (n) classCount.set(n, (classCount.get(n) ?? 0) + 1);
    for (const x of m.members) if (x.ts) fnCount.set(x.ts.name, (fnCount.get(x.ts.name) ?? 0) + 1);
  }
  for (const m of modulesOf(catalog)) {
    const mv = refValue(m.id);
    map.set(m.id, mv);
    if (m.file) {
      map.set(m.file, mv);
      map.set(m.file.slice(m.file.lastIndexOf("/") + 1), mv);
    }
    for (const x of m.members) {
      const n = x.ts?.name;
      if (n && fnCount.get(n) === 1 && n.length >= 4 && !LINK_STOPWORDS.has(n)) map.set(n, mv);
    }
    for (const c of m.classes) {
      const cv = hasPage(c) ? refValue(m.id, c.key) : mv;
      for (const n of new Set([c.ts?.name, c.wren?.name]))
        if (n && classCount.get(n) === 1 && n.length >= 3) map.set(n, cv);
    }
  }
  return map;
}

/** The page for Wren class `name` (its Wren spelling), or null. */
export function referenceClassTopic(catalog: ReferenceCatalog, name: string): string | null {
  for (const m of modulesOf(catalog)) {
    if (m.service === name) return refValue(m.id);
    for (const c of m.classes) if (c.wren?.name === name) return refValue(m.id, c.key);
  }
  return null;
}

/** Where a class name (in `lang`) is documented, preferring `near`'s module. */
function classPage(
  catalog: ReferenceCatalog,
  name: string,
  lang: ReferenceLanguage,
  near: RefModule,
): string | null {
  const base = name.replace(/<.*$/, "").trim();
  const hit = (m: RefModule) =>
    m.classes.find((c) => hasPage(c) && (lang === "wren" ? c.wren?.name : c.ts?.name) === base);
  const local = hit(near);
  if (local) return refValue(near.id, local.key);
  for (const m of modulesOf(catalog)) {
    const c = hit(m);
    if (c) return refValue(m.id, c.key);
  }
  return null;
}

// ── Pages ────────────────────────────────────────────────────────────────

const fence = (lang: string, lines: readonly string[]) =>
  ["```" + lang, ...lines, "```"].join("\n");

const escapeCell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** A doc in `lang`: its examples in that language, or the other
 *  language's, captioned, where it has none (examplesFor). */
function docIn(doc: string, wrenDoc: string | undefined, lang: ReferenceLanguage): string {
  return examplesFor(lang === "wren" && wrenDoc ? wrenDoc : doc, lang);
}

function tsImportPath(file: string): string {
  return `../../${file}`;
}

// Import lines are real code a reader can paste: a module's first few names
// (any subset imports), never an ellipsis.
const IMPORT_NAMES = 3;

function tsImport(file: string, names: readonly string[], typeOnly = false): string {
  const list = names.slice(0, IMPORT_NAMES).join(", ");
  return `import ${typeOnly ? "type " : ""}{ ${list} } from "${tsImportPath(file)}";`;
}

function wrenImport(m: RefModule, names: readonly string[]): string | null {
  if (!m.wrenModule) return null;
  return `import "${m.wrenModule}" for ${names.slice(0, IMPORT_NAMES).join(", ")}`;
}

function availability(m: RefModule, lang: ReferenceLanguage): string {
  if (!m.file) return "*Wren only: written in Wren, with no TypeScript module.*";
  if (m.wrenModule === null)
    return lang === "wren"
      ? "*Not in Wren: this module is TypeScript only, so a script cannot import it. Its TypeScript API is shown below.*"
      : "*TypeScript only: Wren scripts cannot import this module.*";
  return lang === "wren"
    ? `*Also in TypeScript as \`${m.file}\`.*`
    : `*Also in Wren as \`import "${m.wrenModule}"\`.*`;
}

const KIND_ORDER: readonly { kind: RefMemberKind; title: string }[] = [
  { kind: "constructor", title: "Constructors" },
  { kind: "field", title: "Fields" },
  { kind: "property", title: "Properties" },
  { kind: "constant", title: "Constants" },
  { kind: "function", title: "Functions" },
  { kind: "method", title: "Methods" },
  { kind: "event", title: "Events" },
];

function memberKind(x: RefMember, lang: ReferenceLanguage): RefMemberKind {
  const side = (lang === "wren" ? x.wren : x.ts) ?? x.ts ?? x.wren;
  if (!side) throw new Error("Reference member has no language side");
  // Module functions are statics of the service class in Wren.
  return side.kind === "function" && lang === "wren" ? "method" : side.kind;
}

/** The member's name as `lang` spells it (the other language's when it has
 *  none), for tables and headings. */
function memberLabel(x: RefMember, lang: ReferenceLanguage, owner: string | null): string {
  if (lang === "wren" && x.wren) return x.wren.signatures[0] ?? x.wren.name;
  if (lang === "ts" && x.ts) {
    const n = x.ts.name;
    if (x.ts.kind === "constructor") return `new ${owner ?? ""}(…)`;
    if (x.ts.kind === "function" || x.ts.kind === "method") return `${n}()`;
    return n;
  }
  const other = x.ts ?? x.wren;
  if (!other) throw new Error("Reference member has no language side");
  return x.wren && other === x.wren ? (x.wren.signatures[0] ?? other.name) : other.name;
}

/** How a page names why Wren lacks something. */
function notInWrenLabel(x: NotInWren): string {
  return x.kind === "after-release" ? "Not in Wren yet" : "TypeScript only";
}

/** A note for a member `lang` does not have, or null. */
function missingNote(x: RefMember, lang: ReferenceLanguage): string | null {
  if (lang === "wren" && !x.wren)
    return x.notInWren
      ? `*${notInWrenLabel(x.notInWren)}: ${x.notInWren.reason}*`
      : "*TypeScript only: Wren has no counterpart.*";
  if (lang === "ts" && !x.ts) return "*Wren only: TypeScript has no counterpart.*";
  return null;
}

function tag(x: RefMember, lang: ReferenceLanguage): string {
  if (lang === "wren" && !x.wren)
    return x.notInWren?.kind === "after-release" ? " *(not in Wren yet)*" : " *(TypeScript only)*";
  if (lang === "ts" && !x.ts) return " *(Wren only)*";
  return "";
}

function memberSections(
  members: readonly RefMember[],
  lang: ReferenceLanguage,
  owner: string | null,
  level: 2 | 3,
): string[] {
  const lines: string[] = [];
  const h = "#".repeat(level);
  for (const { kind, title } of KIND_ORDER) {
    const rows = members.filter((x) => memberKind(x, lang) === kind);
    if (!rows.length) continue;
    lines.push(`${h} ${title}`, "", "| Member | Summary |", "| --- | --- |");
    for (const x of rows)
      lines.push(
        `| \`${escapeCell(memberLabel(x, lang, owner))}\`${tag(x, lang)} | ${escapeCell(x.summary)} |`,
      );
    lines.push("");
    for (const x of rows) {
      lines.push(`${h}# \`${memberLabel(x, lang, owner)}\``, "");
      const own = lang === "wren" ? x.wren : x.ts;
      const note = missingNote(x, lang);
      if (note) lines.push(note, "");
      if (lang === "wren" && x.wren) lines.push(fence("text", x.wren.typed), "");
      else if (lang === "ts" && x.ts) lines.push(fence("text", x.ts.signatures), "");
      else if (x.ts) lines.push(`In TypeScript:`, "", fence("text", x.ts.signatures), "");
      else if (x.wren) lines.push(`In Wren:`, "", fence("text", x.wren.typed), "");
      if (x.deprecated) lines.push(`**Deprecated.** ${x.deprecated}`, "");
      const doc = docIn(x.doc, x.wrenDoc, lang);
      if (doc) lines.push(doc, "");
      else if (own) lines.push("*Not documented yet.*", "");
    }
  }
  return lines;
}

function modulePage(m: RefModule, lang: ReferenceLanguage): string {
  const wrenSide = lang === "wren" && m.wrenModule !== null;
  const title = wrenSide && m.service ? m.service : m.id;
  const lines = [`# ${title}`, ""];
  lines.push(availability(m, lang), "");
  const pages = m.classes.filter(hasPage);
  if (lang === "wren" && m.wrenModule !== null) {
    const names = [
      ...(m.service ? [m.service] : []),
      ...pages
        .filter((c): c is RefClass & { wren: NonNullable<RefClass["wren"]> } => Boolean(c.wren))
        .map((c) => c.wren.name),
    ];
    const line = wrenImport(m, names);
    if (line) lines.push(fence("wren", [line]), "");
    else if (m.wrenModule === "") lines.push("In scope in every program, with no `import`.", "");
  } else if (m.file) {
    const fns = m.members
      .filter((x): x is RefMember & { ts: NonNullable<RefMember["ts"]> } => Boolean(x.ts))
      .map((x) => x.ts.name);
    const names = fns.length
      ? fns
      : pages
          .filter((c): c is RefClass & { ts: NonNullable<RefClass["ts"]> } => Boolean(c.ts))
          .map((c) => c.ts.name);
    if (names.length) lines.push(fence("ts", [tsImport(m.file, names)]), "");
  }
  const doc = docIn(m.doc, m.wrenDoc, lang);
  if (doc) lines.push(doc, "");
  if (pages.length) {
    lines.push("## Classes and types", "", "| Name | Kind | Summary |", "| --- | --- | --- |");
    const sorted = [...pages].sort((a, b) => className(a, lang).localeCompare(className(b, lang)));
    for (const c of sorted) {
      const missing =
        lang === "wren" && !c.wren
          ? c.notInWren?.kind === "after-release"
            ? " *(not in Wren yet)*"
            : " *(TypeScript only)*"
          : lang === "ts" && !c.ts
            ? " *(Wren only)*"
            : "";
      lines.push(
        `| [${className(c, lang)}](help://${refValue(m.id, c.key)})${missing} | ${kindLabel(c, lang)} | ${escapeCell(c.summary)} |`,
      );
    }
    lines.push("");
  }
  const owner = lang === "wren" ? m.service : null;
  if (m.members.length) {
    if (lang === "wren" && m.service)
      lines.push(`The module's functions are static methods of \`${m.service}\`.`, "");
    lines.push(...memberSections(m.members, lang, owner, 2));
  }
  const inline = m.classes.filter((c) => !hasPage(c));
  if (inline.length) {
    lines.push("## Type aliases", "");
    if (lang === "wren")
      lines.push("*TypeScript only: these are TypeScript types, not Wren classes.*", "");
    for (const c of inline) {
      lines.push(`### \`${c.key}\``, "", fence("text", [c.ts?.decl ?? c.key]), "");
      if (c.doc) lines.push(docIn(c.doc, c.wrenDoc, lang), "");
    }
  }
  return lines.join("\n");
}

function kindLabel(c: RefClass, lang: ReferenceLanguage): string {
  if (lang === "wren" && c.wren)
    return c.wren.crossing === "value" ? "Value" : c.wren.crossing === "handle" ? "Class" : "Class";
  return c.kind === "class"
    ? "Class"
    : c.kind === "interface"
      ? "Interface"
      : c.kind === "enum"
        ? "Enum"
        : "Type";
}

function classPageMarkdown(
  catalog: ReferenceCatalog,
  m: RefModule,
  c: RefClass,
  lang: ReferenceLanguage,
): string {
  const name = className(c, lang);
  const lines = [`# ${name}`, ""];
  const ts = c.ts;
  const wren = c.wren;
  const has = lang === "wren" ? wren : ts;
  if (lang === "wren") {
    if (!wren) {
      if (!ts) throw new Error(`Reference class ${c.key} has no language side`);
      lines.push(
        c.notInWren
          ? `*${notInWrenLabel(c.notInWren)}: ${c.notInWren.reason} Its TypeScript API is shown below.*`
          : `*TypeScript only: Wren has no \`${ts.name}\`. Its TypeScript API is shown below.*`,
        "",
      );
    } else if (ts && ts.name !== wren.name) {
      lines.push(`*TypeScript calls it \`${ts.name}\`.*`, "");
    }
  } else if (!ts) {
    if (!wren) throw new Error(`Reference class ${c.key} has no language side`);
    lines.push(`*Wren only: TypeScript has no counterpart to \`${wren.name}\`.*`, "");
  } else if (wren && wren.name !== ts.name) {
    lines.push(`*Wren calls it \`${wren.name}\`.*`, "");
  }
  const link = (n: string, l: ReferenceLanguage) => {
    const v = classPage(catalog, n, l, m);
    return v ? `[${n}](help://${v})` : `\`${n}\``;
  };
  const side: ReferenceLanguage = has ? lang : lang === "wren" ? "ts" : "wren";
  const lineage: string[] = [];
  const ext = side === "wren" ? c.wren?.extends : c.ts?.extends;
  if (ext) lineage.push(`Inherits from ${link(ext, side)}.`);
  if (side === "wren" && c.wren?.crossing === "value")
    lineage.push("A value: it crosses between a script and the desktop as its fields.");
  if (lineage.length) lines.push(lineage.join(" "), "");
  if (side === "wren") {
    if (!wren) throw new Error(`Reference class ${c.key} has no Wren side`);
    const line = m.wrenModule ? `import "${m.wrenModule}" for ${wren.name}` : null;
    if (line) lines.push(fence("wren", [line]), "");
    else if (m.wrenModule === "") lines.push("In scope in every program, with no `import`.", "");
  } else if (m.file) {
    if (!ts) throw new Error(`Reference class ${c.key} has no TypeScript side`);
    lines.push(fence("ts", [tsImport(m.file, [ts.name], c.kind !== "class")]), "");
    lines.push(fence("text", [ts.decl]), "");
  }
  const doc = docIn(c.doc, c.wrenDoc, lang);
  if (doc) lines.push(doc, "");
  const owner = className(c, side);
  if (c.members.length) lines.push(...memberSections(c.members, lang, owner, 2));
  else lines.push("*No members of its own.*", "");
  lines.push("", `See also: [${m.id}](help://${refValue(m.id)}).`, "");
  return lines.join("\n");
}

function overviewPage(catalog: ReferenceCatalog, lang: ReferenceLanguage): string {
  const lines = [
    "# API Reference",
    "",
    "Every public module of the Yore SDK, for TypeScript apps and Wren scripts alike. The",
    "Wren bindings are generated from the TypeScript source, and the Wren module tree",
    'mirrors the TypeScript tree (`sdk/system/files.ts` is `import "system/files"`), so each',
    "page documents both. Pick a language from the language menu in the toolbar; Help",
    "remembers it.",
    "",
    "Where only one language has something, the page says so rather than leaving it out:",
    "*TypeScript only*, *Wren only*, or *not in Wren yet* for toolkit members the bindings",
    "have not reached.",
    "",
    `You are reading it in **${LANGUAGE_LABELS[lang]}**.`,
    "",
  ];
  for (const a of catalog.areas) {
    lines.push(`## ${a.label}`, "", a.blurb, "");
    for (const m of a.modules) {
      const note = m.wrenModule === null ? " *(TypeScript only)*" : !m.file ? " *(Wren only)*" : "";
      lines.push(
        `- [${m.id}](help://${refValue(m.id)})${note}${m.summary ? ` — ${m.summary}` : ""}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** Markdown for a reference page value in `lang`, or null when the value is
 *  not a reference page. */
export function referencePage(
  catalog: ReferenceCatalog,
  value: string,
  lang: ReferenceLanguage,
): string | null {
  if (value === REFERENCE_OVERVIEW) return overviewPage(catalog, lang);
  const parsed = parseRefValue(value);
  if (!parsed) return null;
  const m = findModule(catalog, parsed.module);
  if (!m) return `# Not found\n\nNo module named \`${parsed.module}\`.`;
  if (!parsed.cls) return modulePage(m, lang);
  const c = m.classes.find((x) => x.key === parsed.cls);
  if (!c) return `# Not found\n\n\`${m.id}\` has no \`${parsed.cls}\`.`;
  return classPageMarkdown(catalog, m, c, lang);
}

/** A page's text in both languages, for full-text search. */
export function referenceSearchText(catalog: ReferenceCatalog, value: string): string {
  return [referencePage(catalog, value, "ts"), referencePage(catalog, value, "wren")]
    .filter(Boolean)
    .join("\n");
}
