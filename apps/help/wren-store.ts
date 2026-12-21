// Help's Wren section — the DOM-free catalog behind it: the Contents
// subtree, the Index keywords, and page resolution for every `wren…` value.
//
// Nothing here is hand-listed that source already knows. Core-library
// members are read from the fork's own source (vendor/wren-docs/src/) and
// the per-app classes from the registry's scripting dictionary.
// Descriptions and the language guide are authored markdown under
// docs/wren/ (see SOURCE.md there); sdk/wren/reference.ts joins the two.
//
// The Desktop Library — every class a script imports, the toolkit's widgets
// and gui/toolkit's Window (what a Wrench program is written against) included —
// is not here: it is the Reference section (reference.ts), which documents
// each module in TypeScript and in Wren. `classTopic` asks it through
// `referenceTopic`.

import { listDictionaries } from "../../sdk/system/scripting/dictionary.ts";
import {
  CORE_CLASSES,
  OPTIONAL_CLASSES,
  classDocPath,
  classPageMarkdown,
  coreClasses,
  parseClassDoc,
  type WrenClass,
} from "../../sdk/wren/reference.ts";
import { propertyAt } from "../../sdk/std/record.ts";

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
  {
    slug: "types",
    title: "Types",
    keywords: [
      "annotations",
      "as",
      "type checking",
      "generics",
      "records",
      "or Null",
      "narrowing",
      "TypeError",
    ],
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
   *  `Files`, `Dialog` link to their class pages. */
  linkMap(): Map<string, string>;
  /** The page that documents Wren class `name` — what another app asks Help
   *  for by class name: the core classes, then the Reference's
   *  (`referenceTopic`), then a scriptable app's class (the App Classes
   *  page). Null when no page covers it. */
  classTopic(name: string, referenceTopic?: (name: string) => string | null): string | null;
  /** Markdown for a `wren…` value, or null when the value is not ours. */
  loadMarkdown(value: string): Promise<string | null>;
}

interface AppLike {
  label?: string;
  verbs?: Record<string, unknown>;
  events?: Record<string, unknown>;
  help?: string;
}

const ATTRIBUTION =
  "---\n\n_Adapted from Wren's documentation, © Robert Nystrom and Wren Contributors, " +
  "under the [MIT license](help://wren:license)._";

export function createWrenCatalog(
  apps: Record<string, AppLike>,
  fetchText: (path: string) => Promise<string>,
): WrenCatalog {
  let loading: Promise<void> | null = null;
  let core = new Map<string, WrenClass>();

  const coreNames = new Set<string>([...CORE_CLASSES, ...OPTIONAL_CLASSES]);

  function linkFor(name: string): string | null {
    return coreNames.has(name) ? `wren:core:${name}` : null;
  }

  async function load(): Promise<void> {
    const [c, wren, random, meta] = await Promise.all([
      fetchText("vendor/wren-docs/src/wren_core.c"),
      fetchText("vendor/wren-docs/src/wren_core.wren"),
      fetchText("vendor/wren-docs/src/wren_opt_random.wren"),
      fetchText("vendor/wren-docs/src/wren_opt_meta.wren"),
    ]);
    core = coreClasses({ c: c, wren: wren, optional: [random, meta] });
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
      'rest of the library. `Calc.press("7")` is shorthand for',
      '`Apps.tell("calc", "press", ["7"])` — the same call, checked against the app\'s declared',
      "arguments. The [Scripting Reference](help://scripting-ref) lists every verb with its",
      "arguments and return type; [Apps](help://ref:system/scripting/apps) covers `Apps.tell` itself.",
      "",
      "| Class | App | Verbs |",
      "| --- | --- | --- |",
    ];
    for (const d of dictionaries) {
      const app = propertyAt(apps, d.appId);
      const name = app?.help ? `[${d.label}](help://app:${d.appId})` : d.label;
      lines.push(
        `| \`${String(d.className)}\` | ${name} | ${Object.keys(d.verbs)
          .map((v) => `\`${v}\``)
          .join(", ")} |`,
      );
    }
    lines.push(
      "",
      "See also: [Scripting Reference](help://scripting-ref), [Bus](help://ref:system/scripting/bus) for app events.",
      "",
    );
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
        { id: "wren:app-classes", label: "App Classes" },
        { id: "wren:license", label: "License" },
      ];
      return { id: "grp:wren", label: "Wren", children };
    },

    linkMap() {
      const map = new Map<string, string>();
      for (const name of core.keys()) map.set(name, `wren:core:${name}`);
      return map;
    },

    classTopic(name, referenceTopic) {
      if (core.has(name)) return `wren:core:${name}`;
      const ref = referenceTopic?.(name);
      if (ref) return ref;
      if (appClasses().some((d) => d.className === name)) return "wren:app-classes";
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
      if (value === "wren:app-classes") return appClassesMarkdown();
      const guide = /^wren:guide:(.+)$/.exec(value);
      if (guide) {
        const guideName = guide[1];
        if (guideName !== undefined) {
          const md = await fetchText(`docs/wren/guide/${guideName}.md`);
          return `${md.trimEnd()}\n\n${ATTRIBUTION}\n`;
        }
      }
      const coreMatch = /^wren:core:(.+)$/.exec(value);
      const name = coreMatch?.[1];
      if (name !== undefined && core.has(name)) {
        const doc = parseClassDoc(await fetchText(classDocPath("core", name)));
        const importLine = (OPTIONAL_CLASSES as readonly string[]).includes(name)
          ? `import "${name.toLowerCase()}" for ${name}`
          : undefined;
        const coreClass = core.get(name);
        if (!coreClass) throw new Error(`Missing Wren core class: ${name}`);
        return classPageMarkdown(coreClass, doc, {
          linkFor,
          importLine,
          footer: ATTRIBUTION,
        });
      }
      return value.startsWith("wren") ? `# Not found\n\nNo Wren topic named \`${value}\`.` : null;
    },
  };
}
