// Help's Wren section — the DOM-free catalog behind it: the Contents
// subtree, the Index keywords, and page resolution for every `wren…` value.
//
// Nothing here is hand-listed that source already knows. Core-library
// members are read from the fork's own source (vendor/wren-docs/src/), the
// Desktop Library from pc's stdlib (sdk/wren/stdlib/), the per-app classes
// from the registry's scripting dictionary, and an app's object model from
// its manifest's lazy `objectModel` thunk (Wrench). Descriptions and the
// language guide are authored markdown under docs/wren/ (see SOURCE.md
// there); sdk/wren/reference.ts joins the two.

import { listDictionaries } from "../../../sdk/system/scripting/dictionary.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "../../../sdk/wren/stdlib-files.ts";
import { GENERATED_MODULES } from "../../../sdk/wren/generated/index.ts";
import { bindingClass } from "../../../sdk/wren/bindings/model.ts";
import type { ClassDesc, ServiceDesc, ValueDesc } from "../../../sdk/wren/bindings/define.ts";
import type { ObjectModelClass } from "../../../sdk/system/scripting/internal/object-model-doc.ts";
import {
  CORE_CLASSES,
  DESKTOP_CLASSES,
  OPTIONAL_CLASSES,
  classDocPath,
  classPageMarkdown,
  descriptorClassDoc,
  coreClasses,
  modelClassMarkdown,
  parseClassDoc,
  parseWrenClasses,
  type WrenClass,
} from "../../../sdk/wren/reference.ts";

/** The language guide, in reading order. `keywords` feed the Index, so a
 *  reader who types "interpolation" lands on Strings. */
export const WREN_GUIDE: readonly { slug: string; title: string; keywords: string[] }[] = [
  {
    slug: "syntax",
    title: "Syntax",
    keywords: ["comments", "identifiers", "reserved words", "newlines", "blocks", "precedence"],
  },
  { slug: "variables", title: "Variables", keywords: ["var", "scope", "shadowing", "assignment"] },
  {
    slug: "values",
    title: "Values",
    keywords: ["booleans", "numbers", "null", "ranges", "hexadecimal", "literals"],
  },
  {
    slug: "strings",
    title: "Strings",
    keywords: [
      "interpolation",
      "string interpolation",
      "escape sequences",
      "raw strings",
      "unicode",
      "code points",
      "bytes",
    ],
  },
  {
    slug: "method-calls",
    title: "Method Calls",
    keywords: ["signatures", "arity", "overloading", "getters", "setters", "subscripts"],
  },
  {
    slug: "control-flow",
    title: "Control Flow",
    keywords: [
      "if",
      "else",
      "while",
      "for",
      "break",
      "continue",
      "loops",
      "truthiness",
      "logical operators",
      "ternary",
    ],
  },
  {
    slug: "classes",
    title: "Classes",
    keywords: [
      "methods",
      "fields",
      "constructors",
      "construct",
      "inheritance",
      "super",
      "this",
      "static methods",
      "operators",
      "operator overloading",
    ],
  },
  {
    slug: "functions",
    title: "Functions and Closures",
    keywords: ["closures", "block arguments", "Fn.new", "callbacks", "lambdas", "upvalues"],
  },
  {
    slug: "lists",
    title: "Lists",
    keywords: ["arrays", "list literals", "list subscripts", "sorting"],
  },
  {
    slug: "maps",
    title: "Maps",
    keywords: ["dictionaries", "hash tables", "map literals", "keys"],
  },
  {
    slug: "fibers",
    title: "Fibers",
    keywords: ["concurrency", "coroutines", "Fiber.yield", "generators", "transfer"],
  },
  {
    slug: "errors",
    title: "Error Handling",
    keywords: ["Fiber.abort", "Fiber.try", "exceptions", "runtime errors", "compile errors"],
  },
  {
    slug: "modules",
    title: "Modules and Imports",
    keywords: ["import", "modules", "random module", "meta module"],
  },
];

export interface WrenOutlineNode {
  id: string;
  label: string;
  leafIcon?: string;
  children?: WrenOutlineNode[];
}

export interface IndexEntry {
  readonly label: string;
  readonly value: string;
}

export interface WrenCatalog {
  ensureLoaded(): Promise<void>;
  /** The `grp:wren` Contents subtree. */
  outline(): WrenOutlineNode;
  /** Keyword Index rows beyond the page titles: every class member, and
   *  each guide page's keywords. */
  indexEntries(): IndexEntry[];
  /** Inline-code token → page, for the section's own pages: `Fiber`,
   *  `VFS`, `Dialog` link to their class pages. */
  linkMap(): Map<string, string>;
  /** The page that documents Wren class `name` — what another app asks Help
   *  for by class name. `objectModel` names the app whose object model the
   *  class is read in (Wrench's `Clipboard` is its own, not the stdlib's);
   *  its model wins, then the language's classes, a scriptable app's class
   *  (the App Classes page), any other model. Null when no page covers it. */
  classTopic(name: string, objectModel?: string): string | null;
  /** Markdown for a `wren…` value, or null when the value is not ours. */
  loadMarkdown(value: string): Promise<string | null>;
}

interface AppLike {
  label?: string;
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  help?: string;
  objectModel?: () => Promise<readonly ObjectModelClass[]>;
}

const ATTRIBUTION =
  "---\n\n_Adapted from Wren's documentation, © Robert Nystrom and Wren Contributors, " +
  "under the [MIT license](help://wren:license)._";

const MODEL_GROUPS: readonly { group: ObjectModelClass["group"]; label: string }[] = [
  { group: "form", label: "Forms" },
  { group: "control", label: "Controls" },
  { group: "menu", label: "Menus" },
  { group: "library", label: "Library" },
];

export function createWrenCatalog(
  apps: Record<string, AppLike>,
  fetchText: (path: string) => Promise<string>,
): WrenCatalog {
  let loading: Promise<void> | null = null;
  let core = new Map<string, WrenClass>();
  const desktop = new Map<string, WrenClass>();
  const generated = new Map<string, ServiceDesc | ClassDesc | ValueDesc>();
  const models = new Map<string, { label: string; classes: readonly ObjectModelClass[] }>();

  const coreNames = new Set<string>([...CORE_CLASSES, ...OPTIONAL_CLASSES]);
  const desktopNames = new Set(DESKTOP_CLASSES.map((c) => c.name));

  function linkFor(name: string): string | null {
    if (coreNames.has(name)) return `wren:core:${name}`;
    if (desktopNames.has(name)) return `wren:desktop:${name}`;
    return null;
  }

  async function load(): Promise<void> {
    const [c, wren, random, meta, ...stdlib] = await Promise.all([
      fetchText("vendor/wren-docs/src/wren_core.c"),
      fetchText("vendor/wren-docs/src/wren_core.wren"),
      fetchText("vendor/wren-docs/src/wren_opt_random.wren"),
      fetchText("vendor/wren-docs/src/wren_opt_meta.wren"),
      ...[...STDLIB_FILES, ...Object.values(STDLIB_MODULE_FILES)].map((f) => fetchText(f)),
    ]);
    core = coreClasses({ c: c!, wren: wren!, optional: [random!, meta!] });
    for (const source of stdlib)
      for (const cls of parseWrenClasses(source))
        if (desktopNames.has(cls.name)) desktop.set(cls.name, cls);
    // Generated classes: members, docs and examples from their descriptors.
    for (const m of GENERATED_MODULES)
      for (const d of m.descriptors)
        if (d.kind !== "topic") {
          desktop.set(d.name, bindingClass(d));
          generated.set(d.name, d);
        }
    for (const [id, app] of Object.entries(apps)) {
      if (!app.objectModel) continue;
      try {
        models.set(id, { label: app.label || id, classes: await app.objectModel() });
      } catch {
        // An app whose model fails to load just has no pages; Help still opens.
      }
    }
  }

  function modelOutline(
    id: string,
    label: string,
    classes: readonly ObjectModelClass[],
  ): WrenOutlineNode {
    const children: WrenOutlineNode[] = [{ id: `wren:model:${id}`, label: "Overview" }];
    for (const { group, label: groupLabel } of MODEL_GROUPS) {
      const members = classes.filter((c) => c.group === group);
      if (!members.length) continue;
      const leaves = members.map((c) => ({ id: `wren:model:${id}:${c.name}`, label: c.name }));
      if (group === "form") children.push(...leaves);
      else
        children.push({ id: `grp:wren:model:${id}:${group}`, label: groupLabel, children: leaves });
    }
    return { id: `grp:wren:model:${id}`, label: `${label} Object Model`, children };
  }

  /** The scriptable apps' classes — the App Classes page's rows. */
  function appClasses() {
    return listDictionaries(apps).filter((d) => apps[d.appId]?.verbs);
  }

  function appClassesMarkdown(): string {
    const dictionaries = appClasses();
    const lines = [
      "# App Classes",
      "",
      "Every app that declares scriptable verbs gets a Wren class of its own, preloaded like the",
      'rest of the Desktop Library. `Calc.press("7")` is shorthand for',
      '`App.tell("calc", "press", ["7"])` — the same call, checked against the app\'s declared',
      "arguments. The [Scripting Reference](help://scripting-ref) lists every verb with its",
      "arguments and return type; [App](help://wren:desktop:App) covers `App.tell` itself.",
      "",
      "| Class | App | Verbs |",
      "| --- | --- | --- |",
    ];
    for (const d of dictionaries) {
      const app = apps[d.appId];
      const name = app?.help ? `[${d.label}](help://app:${d.appId})` : d.label;
      lines.push(
        `| \`${d.className}\` | ${name} | ${Object.keys(d.verbs)
          .map((v) => `\`${v}\``)
          .join(", ")} |`,
      );
    }
    lines.push(
      "",
      "See also: [Scripting Reference](help://scripting-ref), [Bus](help://wren:desktop:Bus) for app events.",
      "",
    );
    return lines.join("\n");
  }

  function modelOverviewMarkdown(id: string): string {
    const model = models.get(id)!;
    const lines = [
      `# ${model.label} Object Model`,
      "",
      `The classes a ${model.label} program is written against, generated from the same`,
      `description ${model.label}'s Properties window, code completion and Object Browser read.`,
      "They exist only inside a running project — Scribe does not have them.",
      "",
    ];
    for (const { group, label } of MODEL_GROUPS) {
      const classes = model.classes.filter((c) => c.group === group);
      if (!classes.length) continue;
      lines.push(`## ${label}`, "", "| Class | What it is |", "| --- | --- |");
      for (const c of classes) {
        const summary = c.description.split(/(?<=\.)\s/)[0] ?? "";
        lines.push(
          `| [${c.name}](help://wren:model:${id}:${c.name}) | ${summary.replace(/\|/g, "\\|")} |`,
        );
      }
      lines.push("");
    }
    if (apps[id]?.help) lines.push(`See also: [${model.label} help](help://app:${id}).`, "");
    return lines.join("\n");
  }

  return {
    ensureLoaded() {
      return (loading ??= load());
    },

    outline() {
      const children: WrenOutlineNode[] = [
        { id: "wren", label: "Overview" },
        {
          id: "grp:wren:guide",
          label: "Language Guide",
          children: WREN_GUIDE.map((g) => ({ id: `wren:guide:${g.slug}`, label: g.title })),
        },
        {
          id: "grp:wren:core",
          label: "Core Library",
          children: [...CORE_CLASSES, ...OPTIONAL_CLASSES].map((n) => ({
            id: `wren:core:${n}`,
            label: n,
          })),
        },
        {
          id: "grp:wren:desktop",
          label: "Desktop Library",
          children: [
            ...DESKTOP_CLASSES.map((c) => ({ id: `wren:desktop:${c.name}`, label: c.name })),
            { id: "wren:desktop-apps", label: "App Classes" },
          ],
        },
        ...[...models].map(([id, m]) => modelOutline(id, m.label, m.classes)),
        { id: "wren:license", label: "License" },
      ];
      return { id: "grp:wren", label: "Wren", children };
    },

    linkMap() {
      const map = new Map<string, string>();
      for (const [id, model] of models)
        for (const cls of model.classes) map.set(cls.name, `wren:model:${id}:${cls.name}`);
      // The language's own classes win a name clash with an app's model.
      for (const name of desktop.keys()) map.set(name, `wren:desktop:${name}`);
      for (const name of core.keys()) map.set(name, `wren:core:${name}`);
      return map;
    },

    classTopic(name, objectModel) {
      const inModel = (id: string) => models.get(id)?.classes.some((c) => c.name === name);
      if (objectModel && inModel(objectModel)) return `wren:model:${objectModel}:${name}`;
      if (core.has(name)) return `wren:core:${name}`;
      if (desktop.has(name)) return `wren:desktop:${name}`;
      if (appClasses().some((d) => d.className === name)) return "wren:desktop-apps";
      for (const id of models.keys()) if (inModel(id)) return `wren:model:${id}:${name}`;
      return null;
    },

    indexEntries() {
      const out: IndexEntry[] = [];
      for (const g of WREN_GUIDE)
        for (const k of g.keywords)
          out.push({ label: `${k} (${g.title})`, value: `wren:guide:${g.slug}` });
      const members = (cls: WrenClass, value: string) => {
        const seen = new Set<string>();
        for (const m of cls.members) {
          // Operators, setters and subscripts (`+`, `name=`, `[_]`) are on the
          // class page; as keywords they would only crowd the list.
          if (m.kind === "operator" || m.kind === "setter" || m.display.startsWith("[")) continue;
          const name = m.display.replace(/[([].*$/, "");
          const label = m.isStatic ? `${cls.name}.${name}` : `${name} (${cls.name})`;
          if (seen.has(label)) continue;
          seen.add(label);
          out.push({ label, value });
        }
      };
      for (const [name, cls] of core) members(cls, `wren:core:${name}`);
      for (const [name, cls] of desktop) members(cls, `wren:desktop:${name}`);
      for (const [id, model] of models) {
        for (const cls of model.classes) {
          const value = `wren:model:${id}:${cls.name}`;
          const seen = new Set<string>();
          for (const m of cls.members) {
            const label = m.isStatic ? `${cls.name}.${m.name}` : `${m.name} (${cls.name})`;
            if (seen.has(label)) continue;
            seen.add(label);
            out.push({ label, value });
          }
        }
      }
      return out;
    },

    async loadMarkdown(value) {
      if (value === "wren") return fetchText("docs/wren/index.md");
      if (value === "wren:license") {
        const license = await fetchText("vendor/wren-docs/LICENSE");
        return [
          "# Wren License",
          "",
          "Wren is © Robert Nystrom and Wren Contributors, under the MIT license. pc builds",
          "its VM from the [codebutler/wren](https://github.com/codebutler/wren) fork, and the",
          "Language Guide and Core Library pages here are adapted from Wren's own",
          "documentation in that tree.",
          "",
          "```text",
          license.trim(),
          "```",
          "",
        ].join("\n");
      }
      if (value === "wren:desktop-apps") return appClassesMarkdown();
      const guide = /^wren:guide:(.+)$/.exec(value);
      if (guide) {
        const md = await fetchText(`docs/wren/guide/${guide[1]}.md`);
        return `${md.trimEnd()}\n\n${ATTRIBUTION}\n`;
      }
      const coreMatch = /^wren:core:(.+)$/.exec(value);
      if (coreMatch && core.has(coreMatch[1]!)) {
        const name = coreMatch[1]!;
        const doc = parseClassDoc(await fetchText(classDocPath("core", name)));
        const importLine = (OPTIONAL_CLASSES as readonly string[]).includes(name)
          ? `import "${name.toLowerCase()}" for ${name}`
          : undefined;
        return classPageMarkdown(core.get(name)!, doc, {
          linkFor,
          importLine,
          footer: ATTRIBUTION,
        });
      }
      const desk = /^wren:desktop:(.+)$/.exec(value);
      if (desk && desktop.has(desk[1]!)) {
        const name = desk[1]!;
        const desc = generated.get(name);
        const doc = desc
          ? descriptorClassDoc(desc)
          : parseClassDoc(await fetchText(classDocPath("desktop", name)));
        const module = DESKTOP_CLASSES.find((c) => c.name === name)?.module;
        return classPageMarkdown(desktop.get(name)!, doc, {
          linkFor,
          ...(module ? { importLine: `import "${module}" for ${name}` } : {}),
          footer:
            "See also: [Desktop Library](help://wren), [App Classes](help://wren:desktop-apps).",
        });
      }
      const model = /^wren:model:([^:]+)(?::(.+))?$/.exec(value);
      if (model && models.has(model[1]!)) {
        const id = model[1]!;
        if (!model[2]) return modelOverviewMarkdown(id);
        const cls = models.get(id)!.classes.find((c) => c.name === model[2]);
        if (cls)
          return modelClassMarkdown(cls, {
            footer: `See also: [${models.get(id)!.label} Object Model](help://wren:model:${id}).`,
          });
      }
      return value.startsWith("wren") ? `# Not found\n\nNo Wren topic named \`${value}\`.` : null;
    },
  };
}
