// Help's contents tree, as nested lists of links, open at the page being read.
// Plain links, so it works and is crawled without script; client.ts opens a
// closed branch in place from `tree.json`, so a page carries only its own path.

import type { OutlineNode } from "../../apps/help/store.ts";
import { escapeHtml } from "./html.ts";
import { lineage, nodePath, WELCOME, type Site } from "./site.ts";

export function treeHtml(site: Site, current: string): string {
  const { helpOutline } = site.content;
  // On Welcome, Help shows what each section holds.
  const open = new Set(
    current === WELCOME.id
      ? helpOutline.nodes.map((node) => node.id)
      : lineage(helpOutline, current).slice(0, -1),
  );
  const row = (node: OutlineNode): string => {
    const isBranch = !!node.children?.length;
    const isOpen = isBranch && open.has(node.id);
    const attrs = [
      `href="${escapeHtml(site.href(nodePath(node)))}"`,
      isBranch ? `data-branch="${escapeHtml(node.id)}" aria-expanded="${String(isOpen)}"` : "",
      node.id === current ? 'aria-current="page"' : "",
      node.id === WELCOME.id ? 'class="welcome"' : "",
    ].filter(Boolean);
    const children = isOpen ? list(node.children ?? []) : "";
    return `<li><a ${attrs.join(" ")}><span>${escapeHtml(node.label)}</span></a>${children}</li>`;
  };
  const list = (nodes: readonly OutlineNode[]): string => `<ul>${nodes.map(row).join("")}</ul>`;
  return list(helpOutline.nodes);
}

/** `tree.json`: each branch's rows. */
export interface TreeRow {
  /** Label. */
  readonly l: string;
  /** Address. */
  readonly u: string;
  /** Its own branch id, when it has children. */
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
