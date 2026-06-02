// Filer's folder-tree sidebar controller — drives the shared Tree widget from
// the VFS: folders only, lazily loaded on expand so the whole filesystem is
// never enumerated up front. Faithful port of v1 js/apps/filer/tree-sidebar.js.
//
//   const tree = createFilerTree({ onNavigate: goTo, currentPath: () => path() });
//   // place tree.render as an accessor child (reactive Tree spec);
//   // call tree.reveal(p) as the main pane navigates (expand + highlight).
//
// A folder is a branch (disclosure twist) only when it actually contains
// subfolders — each load probes one level deep so childless folders are leaves.
// State (the node map / loaded / expanded sets) is plain bookkeeping; a version
// signal triggers the reactive re-render so those reads don't create cycles.
import { Tree } from "pc-ui";
import { createSignal } from "solid";
import type { TreeNode, WidgetTree } from "pc-ui";
import { list as vfsList } from "pc-os/vfs";

interface FsEntry {
  path: string;
  name: string;
  type: string;
}

function parentOf(p: string): string {
  if (!p || p === "/") return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
// Proper ancestors of `path`, root-first: "/Home/Documents" → ["/", "/Home"].
function ancestorsOf(path: string): string[] {
  const out: string[] = [];
  let cur = path;
  while (cur && cur !== "/") {
    cur = parentOf(cur);
    out.unshift(cur);
  }
  return out;
}

export interface FilerTree {
  // Reactive accessor → the Tree spec. Place as an accessor child in the sidebar.
  render: () => WidgetTree;
  // Expand every ancestor of `path` (loading children as needed) so its row is
  // revealed; the current path is highlighted via the Tree's `value`.
  reveal: (path: string) => Promise<void>;
}

export function createFilerTree(opts: { onNavigate: (path: string) => void; currentPath: () => string }): FilerTree {
  const root: TreeNode = { id: "/", label: "PC", icon: "px-computer", children: [] };
  const byId = new Map<string, TreeNode>([["/", root]]);
  const loaded = new Set<string>();
  const expanded = new Set<string>(["/"]);
  const [ver, setVer] = createSignal(0);
  // Functional updater — does NOT read ver(), so calling bump() inside a reactive
  // scope (e.g. the reveal() effect, which runs synchronously when revealing a
  // path with no ancestors like "/") never subscribes that scope to ver. Reading
  // ver() here would: the reveal effect would track ver, bump would write it, and
  // it'd re-run forever (a sync runUpdates↔completeUpdates stack overflow at "/").
  const bump = (): void => { setVer((v: number) => v + 1); };

  // Fetch a folder's subfolders as Tree nodes, probing one level deep so
  // childless folders render as leaves and folders-with-subfolders get an
  // (initially empty) children array → an expandable branch.
  async function fetchChildren(path: string): Promise<TreeNode[]> {
    let items: FsEntry[] = [];
    try {
      // vfsList comes from a checkJs:false v1 JS module; it returns Promise<any>.
      // FsEntry is the narrowest correct shape (path/name/type fields always present).
      const raw: unknown = await vfsList(path);
      // oxlint-disable-next-line typescript/consistent-type-assertions
      items = Array.isArray(raw) ? (raw as FsEntry[]) : [];
    } catch {
      return [];
    }
    const folders = items
      .filter((e) => e.type === "folder")
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    return Promise.all(
      folders.map(async (e) => {
        const node: TreeNode = { id: e.path, label: e.name || e.path, icon: "px-folder" };
        let hasSub = false;
        try {
          // Same host-boundary cast as above; Array.isArray guard narrows unknown→array first.
          const subRaw: unknown = await vfsList(e.path);
          // oxlint-disable-next-line typescript/consistent-type-assertions
          hasSub = Array.isArray(subRaw) && (subRaw as FsEntry[]).some((c) => c.type === "folder");
        } catch {
          /* unreadable → treat as leaf */
        }
        if (hasSub) node.children = [];
        return node;
      }),
    );
  }

  async function ensureLoaded(path: string): Promise<void> {
    const node = byId.get(path);
    if (!node || loaded.has(path) || !Array.isArray(node.children)) return;
    const kids = await fetchChildren(path);
    node.children = kids;
    for (const k of kids) byId.set(k.id, k);
    loaded.add(path);
  }

  const onToggle = async (d: { id: string; expanded: boolean }): Promise<void> => {
    if (d.expanded) {
      expanded.add(d.id);
      await ensureLoaded(d.id);
    } else {
      expanded.delete(d.id);
    }
    bump();
  };
  const onSelect = (d: { id: string }): void => opts.onNavigate(d.id);

  async function reveal(path: string): Promise<void> {
    for (const anc of ancestorsOf(path)) {
      await ensureLoaded(anc);
      expanded.add(anc);
    }
    bump();
  }

  // Initial population (root expanded).
  void ensureLoaded("/").then(bump);

  const render = (): WidgetTree => {
    ver(); // track → re-render whenever the tree mutates (load / toggle / reveal)
    return Tree({
      nodes: [root],
      expanded: new Set(expanded),
      value: opts.currentPath(),
      onSelect,
      onToggle,
      // Host-layout to match v1's `cb-tree.cb-filer-tree` (filer/style.css):
      // fill the sidebar (flex + min-width/min-height:0 so it can shrink), a
      // 4px top/bottom scroll gutter, and the flattened branch emphasis
      // (folders read uniformly here — the twist + folder icon already signal
      // expandability, so v1 drops cb-tree's bold-branch default).
      style: {
        flex: "1 1 auto",
        minWidth: 0,
        minHeight: 0,
        padding: "4px 0",
        "--cb-tree-branch-weight": "normal",
      },
    });
  };

  return { render, reveal };
}
