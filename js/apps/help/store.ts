// Help store — the DOM-free data model behind the view: the Contents
// outline build (Applications/Developer Reference/System APIs), the SDK
// index loader + its cross-reference maps, markdown page resolution, and
// the back/forward navigation history. The view (view.ts) owns ONLY widget
// construction, signal wiring, and the render calls that consume these
// results — see .claude/rules/gui-apps.md "Views are UI-only" (issue #438
// W4).

import { type TreeNode } from "../../../sdk/gui/toolkit.ts";
import {
  appsWithHelp,
  appIndexMarkdown,
  scriptingRefMarkdown,
  welcomeMarkdown,
  type VerbSpec,
} from "./content.ts";
import { moduleApiMarkdown, systemApiIndexMarkdown } from "./api-doc.ts";
import { buildMemoryIndex, searchMemoryIndex, type MemoryFtsIndex } from "../../../sdk/std/fts.ts";
import type { IndexEntry, WrenCatalog } from "./wren-store.ts";

export const TITLE = "Help";

// Tree icons — the MSDN book metaphor: open book for an expanded section,
// closed book for a collapsed one, a page for each topic.
export const ICON_OPEN = "px-book";
export const ICON_CLOSED = "px-notebook";
export const ICON_PAGE = "px-file-text";

// Common verbs that aren't useful as unique cross-reference targets.
export const LINK_STOPWORDS = new Set([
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
]);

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

export interface SdkModule {
  path: string;
  title: string;
  blurb?: string;
  exports?: string[];
}
export interface SdkGroup {
  id: string;
  label: string;
  modules: SdkModule[];
}
interface SdkIndexShape {
  groups: SdkGroup[];
}

// Build the Applications subtree grouped by category, matching the Start
// menu's folder organization.
export function appsByCategoryTree(apps: AppsMap): OutlineNode[] {
  const byCat = new Map<string, AppEntry[]>();
  for (const a of appsWithHelp(apps) as AppEntry[]) {
    const cat = a.category || a.kind || "app";
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(a);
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// ── SDK index (System APIs catalog + cross-reference maps) ─────────────

export interface HelpIndex {
  ensureLoaded(): Promise<void>;
  groups(): SdkGroup[];
  titleOf(path: string): string | undefined;
  groupOf(path: string): SdkGroup | undefined;
  linkMap(): Map<string, string>;
}

// Loaded once from the committed SDK catalog (js/apps/help/sdk-index.json),
// which a main-only job regenerates after merge.
// Derived lookups (per-module title/group, and the token → help-value
// cross-link map used to auto-linkify inline code in rendered pages) are
// built alongside it.
export function createHelpIndex(): HelpIndex {
  let sdkIndex: SdkIndexShape | null = null;
  const sysapiTitle = new Map<string, string>();
  const sysapiGroupOf = new Map<string, SdkGroup>();
  const linkMap = new Map<string, string>(); // token → help value (cross-links)

  return {
    async ensureLoaded(): Promise<void> {
      if (sdkIndex) return;
      try {
        sdkIndex = (await (await fetch("js/apps/help/sdk-index.json")).json()) as SdkIndexShape;
      } catch {
        sdkIndex = { groups: [] };
      }
      const nameCount = new Map<string, number>();
      for (const group of sdkIndex!.groups) {
        for (const mod of group.modules) {
          sysapiTitle.set(mod.path, mod.title);
          sysapiGroupOf.set(mod.path, group);
          for (const name of mod.exports || []) nameCount.set(name, (nameCount.get(name) || 0) + 1);
        }
      }
      for (const group of sdkIndex!.groups) {
        for (const mod of group.modules) {
          const value = "sysapi:" + mod.path;
          const base = mod.path.slice(mod.path.lastIndexOf("/") + 1);
          linkMap.set(base, value); // foo.js
          linkMap.set(mod.path, value); // js/foo.js
          for (const name of mod.exports || []) {
            // Only unambiguous, API-shaped names become links.
            if (nameCount.get(name) === 1 && name.length >= 4 && !LINK_STOPWORDS.has(name)) {
              linkMap.set(name, value);
            }
          }
        }
      }
    },
    groups: () => sdkIndex?.groups || [],
    titleOf: (path) => sysapiTitle.get(path),
    groupOf: (path) => sysapiGroupOf.get(path),
    linkMap: () => linkMap,
  };
}

// Cross-references for a System API page: a few sibling modules in the same
// directory group, plus the scripting guide — the MSDN "See also" web.
export function sysapiSeeAlso(index: HelpIndex, path: string): { title: string; value: string }[] {
  const group = index.groupOf(path);
  const refs: { title: string; value: string }[] = (group?.modules || [])
    .filter((m) => m.path !== path)
    .slice(0, 8)
    .map((m) => ({ title: m.title, value: "sysapi:" + m.path }));
  refs.push({ title: "Cross-App Scripting", value: "doc:docs/cross-app-scripting.md" });
  return refs;
}

export function seeAlsoFooter(refs: { title: string; value: string }[]): string {
  if (!refs.length) return "";
  return (
    "\n\n## See also\n\n" + refs.map((r) => `- [${r.title}](help://${r.value})`).join("\n") + "\n"
  );
}

export function sysapiCatalog(
  index: HelpIndex,
): { group: string; items: { title: string; value: string; blurb?: string }[] }[] {
  return index.groups().map((g) => ({
    group: g.label,
    items: g.modules.map((m) => ({
      title: m.title,
      value: "sysapi:" + m.path,
      blurb: m.blurb,
    })),
  }));
}

// value → markdown string for every kind of Help page.
export async function loadMarkdown(
  value: string,
  apps: AppsMap,
  index: HelpIndex,
  wren?: WrenCatalog,
): Promise<string> {
  if (value === "welcome") return welcomeMarkdown(appsWithHelp(apps).length);
  if (wren) {
    const md = await wren.loadMarkdown(value);
    if (md != null) return md;
  }
  if (value === "app-index") {
    return (
      appIndexMarkdown(apps) +
      seeAlsoFooter([
        { title: "Scripting Reference", value: "scripting-ref" },
        { title: "System APIs", value: "system-apis" },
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
  if (value === "system-apis") return systemApiIndexMarkdown(sysapiCatalog(index));
  if (value.startsWith("app:")) {
    const id = value.slice(4);
    const help = apps[id]?.help;
    if (!help) return `# ${apps[id]?.label || id}\n\nNo help available for this app yet.`;
    const refs = [{ title: "Application Index", value: "app-index" }];
    if (apps[id]?.verbs) refs.unshift({ title: "Scripting Reference", value: "scripting-ref" });
    return (await fetchText(help)) + seeAlsoFooter(refs);
  }
  if (value.startsWith("doc:")) return fetchText(value.slice(4));
  if (value.startsWith("sysapi:")) {
    const path = value.slice("sysapi:".length);
    const source = await fetchText(path);
    return moduleApiMarkdown({
      title: index.titleOf(path) || path,
      path,
      source,
      // api-doc.js's JSDoc default (`seeAlso = []`) infers never[] — cast.
      seeAlso: sysapiSeeAlso(index, path) as never,
    });
  }
  return `# Not found\n\nNo help topic named \`${value}\`.`;
}

// ── Contents outline ─────────────────────────────────────────────────────

export interface Outline {
  nodes: OutlineNode[];
  labelOf: Map<string, string>;
  parentOf: Map<string, string>;
  leaves: OutlineNode[];
}

// The Contents outline. Branch nodes (with `children`) are non-navigable —
// clicking expands them; only leaves load a page.
export function buildOutline(apps: AppsMap, index: HelpIndex, wren?: WrenCatalog): Outline {
  const nodes: OutlineNode[] = [
    { id: "welcome", label: "Welcome", leafIcon: "px-home" },
    { id: "grp:apps", label: "Applications", children: appsByCategoryTree(apps) },
    ...(wren ? [wren.outline()] : []),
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
    {
      id: "grp:sysapi",
      label: "System APIs",
      children: [
        { id: "system-apis", label: "Overview" },
        ...index.groups().map((g) => ({
          id: "grp:sysapi:" + g.id,
          label: g.label,
          children: g.modules.map((m) => ({ id: "sysapi:" + m.path, label: m.title })),
        })),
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
 *  ("Overview") names its section too: "Overview (Wrench Object Model)". */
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

/** Full-text search over every Help page except System APIs (those are
 *  module source, and their names are already in the Index). The index is
 *  built once, on the first query, by loading each page's markdown. */
export function createHelpSearch(
  outline: () => Outline,
  load: (value: string) => Promise<string>,
): HelpSearch {
  let built: Promise<MemoryFtsIndex> | null = null;
  async function build(): Promise<MemoryFtsIndex> {
    const leaves = outline().leaves.filter((l) => !l.id.startsWith("sysapi:"));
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

export function breadcrumb(
  labelOf: Map<string, string>,
  parentOf: Map<string, string>,
  value: string,
): string {
  return [...ancestors(parentOf, value).reverse(), value]
    .map((id) => labelOf.get(id))
    .filter(Boolean)
    .join(" › ");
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
      forward.push(current!);
      current = back.pop()!;
      return current;
    },
    goForward(): string | null {
      if (!forward.length) return null;
      back.push(current!);
      current = forward.pop()!;
      return current;
    },
  };
}
