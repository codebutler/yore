// Headless content loader for the static Yore web site (scripts/site/build.ts).
// Reuses Yore's own blog parser (sdk/lib/blog/posts.ts), app catalog
// (shell/app-table.ts + shell/bundled-wap-catalog.ts), and Help stores
// (apps/help/store.ts, apps/help/wren-store.ts, apps/help/reference.ts) so
// the published web site never drifts from the in-desktop apps.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildIndexEntries,
  buildOutline,
  DEV_DOCS,
  linkifyInlineCode,
  loadMarkdown,
  type AppsMap,
  type Outline,
  type OutlineNode,
} from "../../apps/help/store.ts";
import { createWrenCatalog } from "../../apps/help/wren-store.ts";
import { readCatalog } from "../../apps/help/reference-catalog.ts";
import {
  REFERENCE_OVERVIEW,
  referenceIndexEntries,
  referenceLinkMap,
  referencePage,
  referenceSearchText,
} from "../../apps/help/reference.ts";
import {
  comparePostsNewestFirst,
  isBlogPostFilename,
  parseFrontmatter,
  postMetaFromSource,
  type BlogPostMeta,
} from "../../sdk/lib/blog/posts.ts";
import { parseProject, projectResource } from "../../sdk/wren/runtime/project-model.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../shell/bundled-wap-catalog.ts";
import { installedWrapRows } from "../../shell/wrap-app-manifest.ts";
import { blogPostPath, helpValueToPath } from "./routes.ts";

export interface BlogPostPage {
  readonly meta: BlogPostMeta;
  readonly body: string;
  readonly urlPath: string;
  /** First relative image found in the post, if any (for og:image). */
  readonly firstImage?: string;
}

export interface HelpDocPage {
  readonly id: string;
  readonly title: string;
  readonly urlPath: string;
  /** Primary markdown (or TypeScript markdown for reference pages). */
  readonly markdown: string;
  /** Optional Wren-flavored markdown for dual-language API reference pages. */
  readonly wrenMarkdown?: string;
  /** Plain summary for meta description / search preview. */
  readonly summary: string;
  readonly keywords: readonly string[];
}

export interface SiteContent {
  readonly posts: readonly BlogPostPage[];
  readonly helpOutline: Outline;
  readonly helpPages: readonly HelpDocPage[];
  /** Help's Index: every page and API name, by label. */
  readonly helpIndex: ReturnType<typeof buildIndexEntries>;
  readonly helpPageById: ReadonlyMap<string, HelpDocPage>;
  readonly knownBlogSlugs: ReadonlySet<string>;
  readonly knownDocPaths: ReadonlySet<string>;
}

/** Legacy `.screenshots/` files referenced directly from committed blog posts
 *  (same allowlist as `infra/production/prepare.py`). */
export const BLOG_LEGACY_SCREENSHOTS: ReadonlyMap<string, string> = new Map([
  [
    ".screenshots/claude/tts-system-service-4mfrd4/text-speak-menu.png",
    "/assets/screenshots/tts-system-service-4mfrd4/text-speak-menu.png",
  ],
  [
    ".screenshots/claude/tts-system-service-4mfrd4/speech-voice.png",
    "/assets/screenshots/tts-system-service-4mfrd4/speech-voice.png",
  ],
  [
    ".screenshots/claude/tts-system-service-4mfrd4/speech-alerts.png",
    "/assets/screenshots/tts-system-service-4mfrd4/speech-alerts.png",
  ],
  [
    ".screenshots/claude/github-issue-472-jo031b/filer-linux-mount.png",
    "/assets/screenshots/github-issue-472-jo031b/filer-linux-mount.png",
  ],
  [
    ".screenshots/claude/github-issue-472-jo031b/tray-menu-categories.png",
    "/assets/screenshots/github-issue-472-jo031b/tray-menu-categories.png",
  ],
  [
    ".screenshots/claude/github-issue-440-tnx9vw/440-calc-restored.png",
    "/assets/screenshots/github-issue-440-tnx9vw/440-calc-restored.png",
  ],
]);

function extractSummary(markdown: string, fallback: string): string {
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, " ");
  for (const rawBlock of withoutCode.split(/\n{2,}/)) {
    const trimmed = rawBlock.trim();
    if (!trimmed) continue;
    if (
      trimmed.startsWith("#") ||
      trimmed.startsWith("|") ||
      trimmed.startsWith("---") ||
      trimmed.startsWith("!") ||
      trimmed.startsWith("<")
    ) {
      continue;
    }
    const plain = trimmed
      .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_~>#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (plain.length >= 20) {
      return plain.length > 160 ? `${plain.slice(0, 157).trimEnd()}…` : plain;
    }
  }
  return fallback;
}

function extractFirstImage(markdown: string): string | undefined {
  const m = /!\[[^\]]*\]\(([^)\s]+)/.exec(markdown);
  return m?.[1];
}

function buildAppsMap(repoRoot: string): {
  apps: AppsMap;
  wapHelp: Map<string, string>;
} {
  const apps: AppsMap = {};
  const wapHelp = new Map<string, string>();

  for (const [id, manifest] of Object.entries(APP_TABLE)) {
    apps[id] = manifest as AppsMap[string];
  }

  for (const shipped of SHIPPED_WRAP_PROJECTS) {
    const filePath = shipped.url.startsWith("file://")
      ? fileURLToPath(shipped.url)
      : join(repoRoot, shipped.url);
    const source = readFileSync(filePath, "utf8");
    const project = parseProject(source);
    const helpBytes = projectResource(project, "Help.md");
    if (helpBytes) {
      wapHelp.set(`wap:${shipped.path}`, new TextDecoder("utf-8").decode(helpBytes));
    }
    for (const [id, manifest] of installedWrapRows(shipped.path, project, undefined, true)) {
      apps[id] = manifest as AppsMap[string];
    }
  }

  return { apps, wapHelp };
}

function loadBlogPosts(repoRoot: string): BlogPostPage[] {
  const blogDir = join(repoRoot, "blog");
  const files = readdirSync(blogDir).filter(isBlogPostFilename).sort();
  const posts: BlogPostPage[] = [];
  for (const name of files) {
    const source = readFileSync(join(blogDir, name), "utf8");
    const meta = postMetaFromSource(name, source);
    const { body } = parseFrontmatter(source);
    posts.push({
      meta,
      body,
      urlPath: blogPostPath(meta.slug),
      firstImage: extractFirstImage(body),
    });
  }
  posts.sort((a, b) => comparePostsNewestFirst(a.meta, b.meta));
  return posts;
}

/** Help is written for the desktop's window, with a contents list and a toolbar.
 *  Take out the lines that point at them; the web page has neither. */
export function forTheWeb(markdown: string): string {
  return markdown
    .replace(/ Pick a topic from the list on the left\./, "")
    .replace(/ On its pages, the\s+toolbar's language menu switches between them\./, "")
    .replace(/ Pick a language from the language menu in the toolbar; Help\s+remembers it\./, "");
}

function collectLeafIds(nodes: readonly OutlineNode[]): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.children?.length) out.push(...collectLeafIds(n.children));
    else out.push(n.id);
  }
  return out;
}

export async function loadSiteContent(repoRoot: string): Promise<SiteContent> {
  const readRepoText = (rel: string): Promise<string> => {
    if (rel.startsWith("wap:")) {
      const text = wapHelp.get(rel);
      if (text == null) return Promise.reject(new Error(`Missing bundled wap Help.md for ${rel}`));
      return Promise.resolve(text);
    }
    return Promise.resolve(readFileSync(join(repoRoot, rel), "utf8"));
  };

  const { apps, wapHelp } = buildAppsMap(repoRoot);
  const catalogJson: unknown = JSON.parse(
    readFileSync(join(repoRoot, "apps/help/sdk-index.json"), "utf8"),
  );
  const catalog = readCatalog(catalogJson);
  if (!catalog)
    throw new Error("apps/help/sdk-index.json is stale: run `bun run build:help-index`");

  const wren = createWrenCatalog(apps, readRepoText);
  await wren.ensureLoaded();

  const helpOutline = buildOutline(apps, catalog, "ts", wren);

  const linkMap = new Map([...wren.linkMap(), ...referenceLinkMap(catalog)]);

  // Keyword lookup from Wren index entries (gives richer search hits).
  const keywordsById = new Map<string, Set<string>>();
  for (const entry of wren.indexEntries()) {
    let set = keywordsById.get(entry.value);
    if (!set) {
      set = new Set();
      keywordsById.set(entry.value, set);
    }
    set.add(entry.label);
  }

  const leafIds = collectLeafIds(helpOutline.nodes);
  const helpPages: HelpDocPage[] = [];
  const helpPageById = new Map<string, HelpDocPage>();

  for (const id of leafIds) {
    const label = helpOutline.labelOf.get(id) ?? id;
    const isRef = id === REFERENCE_OVERVIEW || id.startsWith("ref:");

    let rawMd: string;
    if (id.startsWith("app:") && apps[id.slice(4)]?.help?.startsWith("wap:")) {
      // Load bundled .wap Help.md directly without invoking browser VFS.
      const appId = id.slice(4);
      const helpKey = apps[appId]?.help ?? "";
      const body = wapHelp.get(helpKey) ?? `# ${label}\n\nNo help available for this app yet.`;
      const refs = [{ title: "Application Index", value: "app-index" }];
      if (apps[appId]?.verbs)
        refs.unshift({ title: "Scripting Reference", value: "scripting-ref" });
      rawMd =
        body +
        "\n\n## See also\n\n" +
        refs.map((r) => `- [${r.title}](help://${r.value})`).join("\n") +
        "\n";
    } else {
      rawMd = await loadMarkdown(id, apps, catalog, "ts", wren, readRepoText);
    }

    rawMd = forTheWeb(rawMd);
    const markdown = linkifyInlineCode(rawMd, linkMap);

    let wrenMarkdown: string | undefined;
    if (isRef) {
      const rawWren = referencePage(catalog, id, "wren");
      if (rawWren && rawWren !== rawMd) {
        wrenMarkdown = linkifyInlineCode(forTheWeb(rawWren), linkMap);
      }
    }

    // "Overview" says nothing in a search result or a browser tab.
    const parent = helpOutline.labelOf.get(helpOutline.parentOf.get(id) ?? "");
    const title = label === "Overview" && parent ? `${parent} overview` : label;

    const searchKeywords = new Set<string>(keywordsById.get(id) ?? []);
    if (isRef) {
      // Include Wren/TS alternate identifiers for search discoverability.
      const refText = referenceSearchText(catalog, id);
      const headingLine = refText
        .split("\n")[0]
        ?.replace(/^#+\s*/, "")
        .trim();
      if (headingLine && headingLine !== label) searchKeywords.add(headingLine);
    }

    const page: HelpDocPage = {
      id,
      title,
      urlPath: helpValueToPath(id),
      markdown,
      ...(wrenMarkdown ? { wrenMarkdown } : {}),
      summary: extractSummary(rawMd, `${title} — Yore documentation`),
      keywords: [...searchKeywords].slice(0, 24),
    };
    helpPages.push(page);
    helpPageById.set(id, page);
  }

  const posts = loadBlogPosts(repoRoot);
  const knownBlogSlugs = new Set(posts.map((p) => p.meta.slug));
  const knownDocPaths = new Set(DEV_DOCS.map((d) => d.value.slice("doc:".length)));

  return {
    posts,
    helpOutline,
    helpPages,
    helpIndex: buildIndexEntries(helpOutline, [
      ...wren.indexEntries(),
      ...referenceIndexEntries(catalog),
    ]),
    helpPageById,
    knownBlogSlugs,
    knownDocPaths,
  };
}
