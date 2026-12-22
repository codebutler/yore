// Help store — the DOM-free data model behind the view: the Contents
// outline build (Applications/Wren/Reference/Developer Reference), the
// reference catalog loader, markdown page resolution, and the back/forward
// navigation history. The view (view.ts) owns ONLY widget
// construction, signal wiring, and the render calls that consume these
// results — see .claude/rules/gui-apps.md "Views are UI-only" (issue #438
// W4).

import { type Block, type StyledDocument, type TreeNode } from "../../sdk/gui/toolkit.ts";
import {
  appsWithHelp,
  appIndexMarkdown,
  listedApps,
  scriptingRefMarkdown,
  welcomeMarkdown,
  type VerbSpec,
} from "./content.ts";
import { readCatalog, type ReferenceCatalog, type ReferenceLanguage } from "./reference-catalog.ts";
import {
  REFERENCE_OVERVIEW,
  REFERENCE_ROOT,
  referenceOutline,
  referencePage,
  referenceSearchText,
} from "./reference.ts";
import { buildMemoryIndex, searchMemoryIndex, type MemoryFtsIndex } from "../../sdk/std/fts.ts";
import { fuzzyFilter } from "../../sdk/std/fuzzy.ts";
import type { IndexEntry, WrenCatalog } from "./wren-store.ts";
import { propertyAt } from "../../sdk/std/record.ts";

export const TITLE = "Help";

// Tree icons — the MSDN book metaphor: open book for an expanded section,
// closed book for a collapsed one, a page for each topic.
export const ICON_OPEN = "px-book";
export const ICON_CLOSED = "px-notebook";
export const ICON_PAGE = "px-file-text";

// Curated developer docs surfaced from the repo's markdown. Paths are
// relative (previews/Pages serve from a subpath — no leading slash).
export const DEV_DOCS = [
  { value: "doc:README.md", title: "Overview (README)" },
  { value: "doc:docs/cross-app-scripting.md", title: "Cross-App Scripting" },
  { value: "doc:docs/buzz-scripting.md", title: "Buzz Bot Scripting" },
  { value: "doc:docs/terminal.md", title: "Terminal Protocol" },
  { value: "doc:docs/linux.md", title: "Linux Runtime" },
  { value: "doc:docs/dosbox-fs.md", title: "DOSBox Filesystem" },
];

// App categories mirror the Start menu's /Apps folders (see CATEGORY_PATHS
// in app-registry.js). Ordered for display; `game`/`game-beta` are handled
// specially so Beta nests under Games like /Apps/Games/Beta.
export const APP_CATEGORY_LABELS: Record<string, string> = {
  app: "Accessories",
  internet: "Internet",
  media: "Media",
  studio: "Studio",
  desk: "Desk",
  personal: "Personal",
  accessories: "Accessories",
  system: "System",
  setting: "Settings",
  game: "Games",
  "game-beta": "Beta",
};
export const APP_CATEGORY_ORDER = [
  "app",
  "internet",
  "media",
  "studio",
  "desk",
  "personal",
  "accessories",
  "system",
  "setting",
];

export interface OutlineNode {
  id: string;
  label: string;
  leafIcon?: string;
  children?: OutlineNode[];
}
export interface AppEntry {
  id: string;
  label?: string;
  category?: string;
  kind?: string;
}
export interface AppManifest {
  label?: string;
  help?: string;
  verbs?: Record<string, VerbSpec>;
  category?: string;
  kind?: string;
}
export type AppsMap = Record<string, AppManifest>;

// Build the Applications subtree grouped by category, matching the Start
// menu's folder organization.
export function appsByCategoryTree(apps: AppsMap): OutlineNode[] {
  const byCat = new Map<string, AppEntry[]>();
  for (const a of appsWithHelp(apps) as AppEntry[]) {
    const cat = a.category || a.kind || "app";
    let categoryApps = byCat.get(cat);
    if (!categoryApps) {
      categoryApps = [];
      byCat.set(cat, categoryApps);
    }
    categoryApps.push(a);
  }
  const leafNodes = (list: AppEntry[]): OutlineNode[] =>
    [...list]
      .sort((x, y) => (x.label || x.id).localeCompare(y.label || y.id))
      .map((a) => ({ id: "app:" + a.id, label: a.label || a.id }));
  const catLabel = (cat: string) =>
    APP_CATEGORY_LABELS[cat] || cat.charAt(0).toUpperCase() + cat.slice(1);

  const out: OutlineNode[] = [];
  const seen = new Set(["game", "game-beta"]);
  const ordered = [...APP_CATEGORY_ORDER, ...[...byCat.keys()].filter((c) => !seen.has(c))];
  for (const cat of ordered) {
    if (seen.has(cat)) continue;
    seen.add(cat);
    const list = byCat.get(cat);
    if (list?.length) {
      out.push({ id: "grp:appcat:" + cat, label: catLabel(cat), children: leafNodes(list) });
    }
  }
  // Games, with the Beta toys nested underneath (mirrors /Apps/Games/Beta).
  const games = byCat.get("game");
  const beta = byCat.get("game-beta");
  if (games?.length || beta?.length) {
    const children = games ? leafNodes(games) : [];
    if (beta?.length) {
      children.push({ id: "grp:appcat:game-beta", label: "Beta", children: leafNodes(beta) });
    }
    out.push({ id: "grp:appcat:game", label: "Games", children });
  }
  return out;
}

export async function fetchText(path: string): Promise<string> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return res.text();
}

/** Installed project Help uses an explicit reference to its VFS file. */
export async function fetchAppHelp(
  path: string,
  readText: (path: string) => Promise<string> = fetchText,
): Promise<string> {
  if (!path.startsWith("wap:")) return readText(path);
  const projectPath = path.slice("wap:".length);
  const source = await import("../../sdk/system/files.ts").then((files) =>
    files.readText(projectPath),
  );
  const { parseProject, projectResource } = await import("../../sdk/wren/runtime/project-model.ts");
  const bytes = projectResource(parseProject(source), "Help.md");
  if (!bytes) throw new Error(`No Help.md resource in ${projectPath}`);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// ── The reference catalog ───────────────────────────────────────────────

export interface HelpReference {
  ensureLoaded(): Promise<void>;
  /** The catalog, or null when none was built (a PR tree, before the
   *  rebuild-catalogs job on the branch has run; see referenceMissing). */
  catalog(): ReferenceCatalog | null;
}

// apps/help/sdk-index.json: generated by scripts/build-help-index.mjs, which
// a job on main and wrench-integration reruns after every merge.
export function createHelpReference(
  fetchJson: (path: string) => Promise<unknown> = async (path) => (await fetch(path)).json(),
): HelpReference {
  let catalog: ReferenceCatalog | null = null;
  let loading: Promise<void> | null = null;
  return {
    ensureLoaded() {
      return (loading ??= fetchJson("apps/help/sdk-index.json")
        .then((json) => {
          catalog = readCatalog(json);
        })
        .catch(() => {
          catalog = null;
        }));
    },
    catalog: () => catalog,
  };
}

/** The Reference page when there is no catalog to read. */
export function referenceMissingMarkdown(): string {
  return [
    "# API Reference",
    "",
    "The API reference is generated from the SDK's source, and this copy of the desktop",
    "does not have it yet. A job rebuilds it after every merge; in a working tree,",
    "run `bun run build:help-index` and reopen Help.",
    "",
  ].join("\n");
}

export function seeAlsoFooter(refs: { title: string; value: string }[]): string {
  if (!refs.length) return "";
  return (
    "\n\n## See also\n\n" + refs.map((r) => `- [${r.title}](help://${r.value})`).join("\n") + "\n"
  );
}

// Linkify inline-code mentions of known API tokens into `help://` links —
// the MSDN deep cross-referencing. `map` is token → help value. Only
// single-backtick inline code is touched, fenced code blocks are skipped,
// and a token that is already a link's label is left alone.
export function linkifyInlineCode(md: string, map: Map<string, string>): string {
  if (!md || map.size === 0) return md;
  let inFence = false;
  return md
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      // A heading names what the page documents; it links nowhere.
      if (inFence || line.startsWith("#")) return line;
      return line.replace(
        /(\[)?`([^`]+)`(\]\()?/g,
        (whole: string, open: string | undefined, tok: string, linkLabel: string | undefined) => {
          if (open || linkLabel) return whole; // already a link's label
          const value = map.get(tok);
          return value ? `[\`${tok}\`](help://${value})` : whole;
        },
      );
    })
    .join("\n");
}

/** Languages whose fenced examples Help shows in a read-only code editor
 *  (highlighted), by the editor's language key. */
const EDITOR_LANGUAGES: Readonly<Record<string, "wren" | "typescript">> = {
  wren: "wren",
  ts: "typescript",
  typescript: "typescript",
};

export interface CodeExample {
  readonly language: "wren" | "typescript";
  readonly text: string;
}

/** `doc` with every Wren or TypeScript code block turned into an embed
 *  block, and the examples by embed key: the view fills each with a
 *  read-only CodeEditor. Other code (signatures, plain text) stays a
 *  CodeBlock. */
export function codeExamples(doc: StyledDocument): {
  document: StyledDocument;
  examples: Map<string, CodeExample>;
} {
  const examples = new Map<string, CodeExample>();
  const walk = (blocks: readonly Block[]): Block[] =>
    blocks.map((b): Block => {
      if (b.kind === "code") {
        const language = propertyAt(EDITOR_LANGUAGES, b.language);
        if (!language) return b;
        const key = `example:${String(examples.size)}`;
        examples.set(key, { language, text: b.code.replace(/\n$/, "") });
        return { kind: "embed", key };
      }
      if (b.kind === "quote") return { ...b, blocks: walk(b.blocks) };
      if (b.kind === "list")
        return { ...b, items: b.items.map((i) => ({ ...i, blocks: walk(i.blocks) })) };
      return b;
    });
  return { document: { blocks: walk(doc.blocks) }, examples };
}

// value → markdown string for every kind of Help page. Reference pages are
// in `lang`.
export async function loadMarkdown(
  value: string,
  apps: AppsMap,
  catalog: ReferenceCatalog | null,
  lang: ReferenceLanguage,
  wren?: WrenCatalog,
  readText: (path: string) => Promise<string> = fetchText,
): Promise<string> {
  if (value === "welcome") return welcomeMarkdown(listedApps(apps).length);
  if (value === REFERENCE_OVERVIEW || value.startsWith("ref:")) {
    if (!catalog) return referenceMissingMarkdown();
    return (
      referencePage(catalog, value, lang) ?? `# Not found\n\nNo help topic named \`${value}\`.`
    );
  }
  if (wren) {
    const md = await wren.loadMarkdown(value);
    if (md != null) return md;
  }
  if (value === "app-index") {
    return (
      appIndexMarkdown(apps) +
      seeAlsoFooter([
        { title: "Scripting Reference", value: "scripting-ref" },
        { title: "API Reference", value: REFERENCE_OVERVIEW },
      ])
    );
  }
  if (value === "scripting-ref") {
    return (
      scriptingRefMarkdown(apps) +
      seeAlsoFooter([
        { title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" },
        { title: "Application Index", value: "app-index" },
      ])
    );
  }
  if (value.startsWith("app:")) {
    const id = value.slice(4);
    const help = apps[id]?.help;
    if (!help) return `# ${apps[id]?.label || id}\n\nNo help available for this app yet.`;
    const refs = [{ title: "Application Index", value: "app-index" }];
    if (apps[id]?.verbs) refs.unshift({ title: "Scripting Reference", value: "scripting-ref" });
    return (await fetchAppHelp(help, readText)) + seeAlsoFooter(refs);
  }
  if (value.startsWith("doc:")) return readText(value.slice(4));
  return `# Not found\n\nNo help topic named \`${value}\`.`;
}

/** A page's text for full-text search: a reference page in both languages,
 *  so `getAppValue` and `Prefs.get` find the same page. */
export async function loadSearchText(
  value: string,
  apps: AppsMap,
  catalog: ReferenceCatalog | null,
  wren?: WrenCatalog,
  readText: (path: string) => Promise<string> = fetchText,
): Promise<string> {
  if (catalog && (value === REFERENCE_OVERVIEW || value.startsWith("ref:")))
    return referenceSearchText(catalog, value);
  return loadMarkdown(value, apps, catalog, "ts", wren, readText);
}

// ── Contents outline ─────────────────────────────────────────────────────

export interface Outline {
  nodes: OutlineNode[];
  labelOf: Map<string, string>;
  parentOf: Map<string, string>;
  leaves: OutlineNode[];
}

// The Contents outline. Branch nodes (with `children`) are non-navigable —
// clicking expands them; only leaves load a page. Reference class names
// follow `lang` (TypeScript's `LocalDate` is Wren's `Date`).
export function buildOutline(
  apps: AppsMap,
  catalog: ReferenceCatalog | null,
  lang: ReferenceLanguage,
  wren?: WrenCatalog,
): Outline {
  const nodes: OutlineNode[] = [
    { id: "welcome", label: "Welcome", leafIcon: "px-home" },
    { id: "grp:apps", label: "Applications", children: appsByCategoryTree(apps) },
    ...(wren ? [wren.outline()] : []),
    catalog
      ? referenceOutline(catalog, lang)
      : {
          id: REFERENCE_ROOT,
          label: "API Reference",
          children: [{ id: REFERENCE_OVERVIEW, label: "Overview" }],
        },
    {
      id: "grp:dev",
      label: "Developer Reference",
      children: [
        { id: "app-index", label: "Application Index" },
        { id: "scripting-ref", label: "Scripting Reference" },
        {
          id: "grp:guides",
          label: "Guides",
          children: DEV_DOCS.map((d) => ({ id: d.value, label: d.title })),
        },
      ],
    },
  ];

  const labelOf = new Map<string, string>();
  const parentOf = new Map<string, string>();
  const leaves: OutlineNode[] = [];
  (function walk(list: OutlineNode[], parent: string | null): void {
    for (const n of list) {
      labelOf.set(n.id, n.label);
      if (parent) parentOf.set(n.id, parent);
      if (Array.isArray(n.children)) walk(n.children, n.id);
      else leaves.push(n);
    }
  })(nodes, null);

  return { nodes, labelOf, parentOf, leaves };
}

// ── Index + Search ───────────────────────────────────────────────────────

/** The Index tab's rows: every page by title, plus the keyword entries a
 *  section contributes (the Wren section's class members and guide
 *  keywords), sorted case-insensitively. Same label + target appears once. */
export function buildIndexEntries(
  outline: Outline,
  extra: readonly IndexEntry[] = [],
): IndexEntry[] {
  const seen = new Set<string>();
  const out: IndexEntry[] = [];
  for (const e of [...leafEntries(outline), ...extra]) {
    const key = `${e.label}\u0000${e.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out.sort(
    (a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) ||
      a.value.localeCompare(b.value),
  );
}

/** Every page as `{ label, value }`. A title more than one page shares
 *  ("Overview") names its section too: "Overview (Wren)". */
export function leafEntries(outline: Outline): IndexEntry[] {
  const count = new Map<string, number>();
  for (const l of outline.leaves) count.set(l.label, (count.get(l.label) ?? 0) + 1);
  return outline.leaves.map((l) => {
    const parent = outline.labelOf.get(outline.parentOf.get(l.id) ?? "");
    const shared = (count.get(l.label) ?? 0) > 1 && parent;
    return { label: shared ? `${l.label} (${parent})` : l.label, value: l.id };
  });
}

/** Index rows whose label contains every word of `query` (case-insensitive),
 *  rows that START with the query first. */
export function filterIndexEntries(entries: readonly IndexEntry[], query: string): IndexEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...entries];
  const words = q.split(/\s+/);
  const hits = entries.filter((e) => {
    const label = e.label.toLowerCase();
    return words.every((w) => label.includes(w));
  });
  const starts = hits.filter((e) => e.label.toLowerCase().startsWith(q));
  return [...starts, ...hits.filter((e) => !e.label.toLowerCase().startsWith(q))];
}

/** Markdown → the words a reader would search for: no link targets, fence
 *  markers, table rules or emphasis marks. */
export function markdownToSearchText(md: string): string {
  return md
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/^```.*$/gm, " ")
    .replace(/[#>*_`|[\]-]+/g, " ");
}

export interface HelpSearch {
  /** Ranked page values for a full-text query; builds the index on first use. */
  search(query: string): Promise<{ value: string; label: string }[]>;
}

/** Full-text search over every Help page. The index is built once, on the
 *  first query, by loading each page's text. */
export function createHelpSearch(
  outline: () => Outline,
  load: (value: string) => Promise<string>,
): HelpSearch {
  let built: Promise<MemoryFtsIndex> | null = null;
  async function build(): Promise<MemoryFtsIndex> {
    const leaves = outline().leaves;
    const docs = await Promise.all(
      leaves.map(async (l) => ({
        id: l.id,
        title: l.label,
        text: markdownToSearchText(await load(l.id).catch(() => "")),
      })),
    );
    return buildMemoryIndex(docs);
  }
  return {
    async search(query) {
      const index = await (built ??= build());
      const labels = new Map(leafEntries(outline()).map((e) => [e.value, e.label]));
      return searchMemoryIndex(index, query).map((value) => ({
        value,
        label: labels.get(value) ?? value,
      }));
    },
  };
}

// Build yore-tree nodes from the outline, choosing the book/page glyph from
// the current expanded state so collapsed sections show a closed book.
export function outlineToTreeNodes(nodes: OutlineNode[], expanded: Set<string>): TreeNode[] {
  return nodes.map((n) => {
    if (Array.isArray(n.children)) {
      return {
        id: n.id,
        label: n.label,
        icon: expanded.has(n.id) ? ICON_OPEN : ICON_CLOSED,
        children: outlineToTreeNodes(n.children, expanded),
      };
    }
    return { id: n.id, label: n.label, icon: n.leafIcon || ICON_PAGE };
  });
}

export function ancestors(parentOf: Map<string, string>, value: string): string[] {
  const chain: string[] = [];
  let p = parentOf.get(value);
  while (p) {
    chain.push(p);
    p = parentOf.get(p);
  }
  return chain;
}

// ── Location field (crumbs + typing a topic) ────────────────────────────

/** One crumb of the Location field (the address field's AddressCrumb). */
export interface LocationCrumb {
  readonly label: string;
  /** The page a press opens; none for the page you are on. */
  readonly address?: string;
}

/** A completion row of the Location field. */
export interface LocationSuggestion {
  readonly address: string;
  readonly label: string;
  readonly detail?: string;
}

/** The page a section opens: its own Overview, if it has one. A section
 *  without one is not a page (the Contents tree only expands it), so its
 *  crumb is not a link either. */
export function sectionPage(outline: Outline, id: string): string | null {
  const overview = outline.leaves.find(
    (leaf) => outline.parentOf.get(leaf.id) === id && leaf.label === "Overview",
  );
  return overview?.id ?? null;
}

/** The Location field's crumbs for a page: its sections, then the page. */
export function locationCrumbs(outline: Outline, value: string): LocationCrumb[] {
  const chain = [...ancestors(outline.parentOf, value).reverse(), value];
  return chain
    .filter((id) => outline.labelOf.has(id))
    .map((id) => {
      const label = outline.labelOf.get(id);
      if (label === undefined) throw new Error(`Missing outline label for ${id}`);
      if (id === value) return { label };
      const page = sectionPage(outline, id);
      return page ? { label, address: page } : { label };
    });
}

const MAX_LOCATION_SUGGESTIONS = 8;

/** Pages whose title fits what is typed, best first, each with its sections. */
export function locationSuggestions(outline: Outline, text: string): LocationSuggestion[] {
  const query = text.trim();
  if (!query) return [];
  return fuzzyFilter(query, outline.leaves, (leaf) => leaf.label)
    .slice(0, MAX_LOCATION_SUGGESTIONS)
    .map(({ item }) => ({
      address: item.id,
      label: item.label,
      detail: ancestors(outline.parentOf, item.id)
        .reverse()
        .map((id) => outline.labelOf.get(id))
        .filter(Boolean)
        .join(" / "),
    }));
}

/** The page a typed location names: a page id, a title, or the best match. */
export function resolveLocation(outline: Outline, text: string): string | null {
  const query = text.trim();
  if (!query) return null;
  if (outline.leaves.some((leaf) => leaf.id === query)) return query;
  const lower = query.toLowerCase();
  const exact = outline.leaves.find((leaf) => leaf.label.toLowerCase() === lower);
  if (exact) return exact.id;
  return fuzzyFilter(query, outline.leaves, (leaf) => leaf.label)[0]?.item.id ?? null;
}

// ── Navigation history (back/forward + current topic) ───────────────────

export interface HelpHistory {
  current(): string | null;
  canBack(): boolean;
  canForward(): boolean;
  /** Navigate to `value`. When `record` is true (the click/link path),
   * pushes the old current onto the back stack and clears forward —
   * matching the classic `select(value, push=true)` branch. Returns false
   * (no-op) if value === current, regardless of `record`. */
  push(value: string, record: boolean): boolean;
  /** Set current directly, without touching the stacks (the classic
   * `replay` — used by Back/Forward to land on an already-known value). */
  replace(value: string): void;
  /** Pop the back stack → current (pushing the old current to forward).
   * Returns the new current, or null if there's nothing to go back to. */
  goBack(): string | null;
  /** Mirror of goBack for the forward stack. */
  goForward(): string | null;
}

export function createHelpHistory(): HelpHistory {
  const back: string[] = [];
  const forward: string[] = [];
  let current: string | null = null;
  return {
    current: () => current,
    canBack: () => back.length > 0,
    canForward: () => forward.length > 0,
    push(value: string, record: boolean): boolean {
      if (value === current) return false;
      if (record && current != null) {
        back.push(current);
        forward.length = 0;
      }
      current = value;
      return true;
    },
    replace(value: string): void {
      current = value;
    },
    goBack(): string | null {
      if (!back.length) return null;
      if (current === null) throw new TypeError("Help back history has no current page");
      forward.push(current);
      const previous = back.pop();
      if (previous === undefined) throw new TypeError("Help back history lost its page");
      current = previous;
      return current;
    },
    goForward(): string | null {
      if (!forward.length) return null;
      if (current === null) throw new TypeError("Help forward history has no current page");
      back.push(current);
      const next = forward.pop();
      if (next === undefined) throw new TypeError("Help forward history lost its page");
      current = next;
      return current;
    },
  };
}
