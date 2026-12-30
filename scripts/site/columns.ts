// The column browser: the whole site as columns, one per level, open at the
// page being read. Plain links, so it works and is crawled without script;
// client.ts opens a branch in place from `tree.json`.

import type { OutlineNode } from "../../apps/help/store.ts";
import type { BlogPostPage, HelpDocPage } from "./content.ts";
import { escapeHtml } from "./html.ts";
import type { Mark } from "./markdown.ts";
import { blogMonthPath } from "./routes.ts";
import {
  BLOG,
  dayNumber,
  dayOf,
  lineage,
  monthLabel,
  monthOf,
  nodePath,
  SECTIONS,
  WELCOME,
  type Site,
  type Topic,
} from "./site.ts";

interface Row {
  readonly label: string;
  readonly path: string;
  readonly count?: string;
  /** This row is the page. */
  readonly current?: boolean;
  /** This row's children are the next column. */
  readonly open?: boolean;
  /** The outline group `tree.json` lists under this id. */
  readonly branch?: string;
}

function rowHtml(site: Site, row: Row): string {
  const attrs = [
    `href="${escapeHtml(site.href(row.path))}"`,
    row.current ? 'aria-current="page"' : "",
    row.branch ? `data-branch="${escapeHtml(row.branch)}"` : "",
    row.branch || row.open ? `aria-expanded="${String(row.open === true)}"` : "",
  ].filter(Boolean);
  const count = row.count ? `<span class="n">${row.count}</span>` : "";
  return `<li><a ${attrs.join(" ")}><span>${escapeHtml(row.label)}</span>${count}</a></li>`;
}

function column(site: Site, rows: readonly Row[], classes = "", attrs = ""): string {
  return `<ul class="col${classes && ` ${classes}`}"${attrs}>${rows.map((r) => rowHtml(site, r)).join("")}</ul>`;
}

/** The first column is the colour key: a tab per section, the open one joined
 *  to its columns. */
function rootColumn(site: Site, active: string): string {
  const tabs = SECTIONS.map((section) => {
    const row: Row = {
      label: section.label,
      path: section.path,
      ...(section.id.startsWith("grp:") ? { branch: section.id } : {}),
      ...(section.id !== active ? {} : section === WELCOME ? { current: true } : { open: true }),
    };
    return rowHtml(site, row).replace("<li>", `<li data-stock="${section.stock}">`);
  });
  return `<ul class="col root">${tabs.join("")}</ul>`;
}

/** The last column is white: places inside this page. */
export function pageColumn(marks: readonly Mark[], lang?: "ts" | "wren"): string {
  if (marks.length < 2) return "";
  const rows = marks.map((mark, i) =>
    mark.level === 2 && marks[i + 1]?.level === 3
      ? `<li class="head">${escapeHtml(mark.label)}</li>`
      : `<li><a href="#${escapeHtml(mark.id)}"><span>${escapeHtml(mark.label)}</span></a></li>`,
  );
  return `<ul class="col here"${lang ? ` data-only="${lang}"` : ""} aria-label="On this page">${rows.join("")}</ul>`;
}

const branchOf = (node: OutlineNode): Partial<Row> =>
  node.children?.length ? { branch: node.id } : {};

/** Every section's first level side by side, each on its own paper. */
export function allSectionsColumns(site: Site, active = ""): string {
  const columns = SECTIONS.filter((s) => s !== WELCOME).map((section) => {
    const rows: Row[] =
      section === BLOG
        ? monthRows(site)
        : (site.nodes.get(section.id)?.children ?? []).map((node) => ({
            label: node.label,
            path: nodePath(node),
            ...branchOf(node),
          }));
    return column(site, rows, "fan", ` data-stock="${section.stock}" data-of="${section.id}"`);
  });
  return rootColumn(site, active) + columns.join("");
}

export function docsColumns(site: Site, page: HelpDocPage, here: string): string {
  if (page.id === WELCOME.id) return allSectionsColumns(site, WELCOME.id);
  const path = lineage(site.content.helpOutline, page.id);
  const columns = path.slice(0, -1).map((id, level) =>
    column(
      site,
      (site.nodes.get(id)?.children ?? []).map((node) => ({
        label: node.label,
        path: nodePath(node),
        ...branchOf(node),
        ...(node.id === page.id ? { current: true } : {}),
        ...(node.children?.length && node.id === path[level + 1] ? { open: true } : {}),
      })),
    ),
  );
  return rootColumn(site, path[0] ?? "") + columns.join("") + here;
}

const monthRows = (site: Site, open?: string): Row[] =>
  [...site.months].map(([month, posts]) => ({
    label: monthLabel(month),
    path: blogMonthPath(month),
    count: String(posts.length),
    ...(month === open ? { open: true } : {}),
  }));

/** Posts of one month, that month open. */
export function monthColumns(site: Site, month: string, post?: BlogPostPage, here = ""): string {
  const rows = (site.months.get(month) ?? []).map((p) => ({
    label: p.meta.title,
    path: p.urlPath,
    count: dayNumber(dayOf(p)),
    ...(p === post ? { current: true } : {}),
  }));
  return (
    rootColumn(site, BLOG.id) +
    column(site, monthRows(site, month)) +
    column(site, rows, "posts") +
    here
  );
}

/** Five columns of ten rows; the last row leads to the rest. */
const TOPICS_SHOWN = 49;

/** The blog with no month open: months, and the topics written about most. */
export function topicColumns(site: Site, current?: Topic): string {
  const rows: Row[] = site.topics.slice(0, TOPICS_SHOWN).map((topic) => ({
    label: topic.label,
    path: topic.path,
    count: String(topic.posts.length),
    ...(topic === current ? { current: true } : {}),
  }));
  rows.push({ label: "All topics", path: "/blog/tags/" });
  return rootColumn(site, BLOG.id) + column(site, monthRows(site)) + column(site, rows, "topics");
}

export function postColumns(site: Site, post: BlogPostPage, here: string): string {
  return monthColumns(site, monthOf(post), post, here);
}

/** `tree.json`: each group's rows, for opening a column without leaving the page. */
export interface TreeRow {
  /** Label. */
  readonly l: string;
  /** Address. */
  readonly u: string;
  /** Its own group id, when it has children. */
  readonly b?: string;
}
export function treeJson(site: Site): Record<string, TreeRow[]> {
  const tree: Record<string, TreeRow[]> = {};
  for (const [id, node] of site.nodes) {
    if (!node.children?.length) continue;
    tree[id] = node.children.map((child) => ({
      l: child.label,
      u: site.href(nodePath(child)),
      ...(child.children?.length ? { b: child.id } : {}),
    }));
  }
  return tree;
}
