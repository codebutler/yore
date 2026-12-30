// The site as the page builders see it: the Help outline as paths, and the blog
// by month and by topic. Every address it hands out carries the base path.

import type { Outline, OutlineNode } from "../../apps/help/store.ts";
import { formatBlogDate } from "../../sdk/lib/blog/posts.ts";
import type { BlogPostPage, SiteContent } from "./content.ts";
import { groupBy } from "./html.ts";
import { basePathOf, blogTagPath, helpValueToPath, toAbsoluteUrl, withBasePath } from "./routes.ts";

export interface Section {
  /** The Help outline's top-level id, or `blog`. */
  readonly id: string;
  readonly label: string;
  /** Its first page, as a route. */
  readonly path: string;
}

export const WELCOME: Section = { id: "welcome", label: "Welcome", path: "/docs/" };
export const BLOG: Section = { id: "blog", label: "Blog", path: "/blog/" };
/** Help's top level, in its order. */
export const HELP_SECTIONS: readonly Section[] = [
  WELCOME,
  { id: "grp:apps", label: "Applications", path: "/docs/apps/" },
  { id: "grp:wren", label: "Wren", path: "/docs/wren/" },
  { id: "grp:ref", label: "API Reference", path: "/docs/reference/" },
  { id: "grp:dev", label: "Developer", path: "/docs/guides/overview/" },
];

export interface Topic {
  readonly label: string;
  readonly path: string;
  readonly posts: readonly BlogPostPage[];
}

export interface Site {
  readonly content: SiteContent;
  /** `https://docs.yore.computer` or `https://codebutler.github.io/yore`. */
  readonly baseUrl: string;
  readonly basePath: string;
  readonly nodes: ReadonlyMap<string, OutlineNode>;
  /** Posts by `YYYY-MM`, newest month first. */
  readonly months: ReadonlyMap<string, readonly BlogPostPage[]>;
  /** Topics with the most posts first. */
  readonly topics: readonly Topic[];
  /** A route as an address for HTML. */
  readonly href: (path: string) => string;
  /** A route as a full URL, for metadata and feeds. */
  readonly absolute: (path: string) => string;
}

export function createSite(content: SiteContent, baseUrl: string): Site {
  const base = baseUrl.replace(/\/+$/, "");
  const basePath = basePathOf(base);
  const nodes = new Map<string, OutlineNode>();
  const walk = (list: readonly OutlineNode[]): void => {
    for (const node of list) {
      nodes.set(node.id, node);
      if (node.children) walk(node.children);
    }
  };
  walk(content.helpOutline.nodes);
  return {
    content,
    baseUrl: base,
    basePath,
    nodes,
    months: groupBy(content.posts, monthOf),
    topics: topicsOf(content.posts),
    href: (path) => withBasePath(basePath, path),
    absolute: (path) => toAbsoluteUrl(base, path),
  };
}

/** Tags that make one address ("Wren", "wren") are one topic. */
function topicsOf(posts: readonly BlogPostPage[]): Topic[] {
  const topics = new Map<string, { label: string; posts: BlogPostPage[] }>();
  for (const post of posts) {
    for (const tag of post.meta.tags) {
      if (!tag.trim()) continue;
      const path = blogTagPath(tag);
      const topic = topics.get(path);
      if (!topic) topics.set(path, { label: tag.trim(), posts: [post] });
      else if (!topic.posts.includes(post)) topic.posts.push(post);
    }
  }
  return [...topics]
    .map(([path, topic]) => ({ path, ...topic }))
    .sort((a, b) => b.posts.length - a.posts.length || a.label.localeCompare(b.label));
}

// ── The Help outline ─────────────────────────────────────────────────

/** From the section down to the page. */
export function lineage(outline: Outline, id: string): string[] {
  const path = [id];
  for (let up = outline.parentOf.get(id); up; up = outline.parentOf.get(up)) path.unshift(up);
  return path;
}

export function sectionOf(outline: Outline, id: string): Section {
  const [top] = lineage(outline, id);
  return HELP_SECTIONS.find((s) => s.id === top) ?? WELCOME;
}

/** A node's page. A group has none of its own and leads to its first. */
export function nodePath(node: OutlineNode): string {
  const first = node.children?.[0];
  return first ? nodePath(first) : helpValueToPath(node.id);
}

// ── Dates ────────────────────────────────────────────────────────────

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

/** `2026-12-24` */
export function dayOf(post: BlogPostPage): string {
  return formatBlogDate(post.meta.date, post.meta.slug);
}
/** `2026-12` */
export function monthOf(post: BlogPostPage): string {
  return dayOf(post).slice(0, 7);
}
/** `December 2026` */
export function monthLabel(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;
}
