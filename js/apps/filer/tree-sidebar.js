// Filer's folder-tree sidebar. Drives the shared Tree pc-ui widget
// (js/lib/pc-ui-dom/widgets/tree.js) from the VFS: folders only, lazily
// loaded on expand so the whole filesystem is never enumerated up front.
//
//   const tree = createFilerTree({ onNavigate: (path) => nav(path) });
//   aside.appendChild(tree.el);
//   tree.setCurrentPath('/Home');   // reveal + highlight as the main
//                                    // pane navigates
//   tree.destroy();                  // on window close
//
// Selecting a node navigates the host window; the controller mirrors the
// window's current folder by revealing + highlighting it. A folder is a
// branch (disclosure twist) only when it actually contains subfolders —
// each load probes one level deep so childless folders render as leaves.

import { Tree } from "pc-ui";
import { list as vfsList, stat as vfsStat, subscribe as vfsSubscribe } from "../../vfs/index.js";
import { glyphForEntry } from "../../icon-glyph.js";

// Resolve a VFS folder entry to a single px-icon class. Composed specs
// ({base,inside} / {img}) — used for a few Library subfolders / logo
// folders — collapse to the plain folder glyph in the tree.
function folderIcon(entry) {
  const g = glyphForEntry(entry);
  return typeof g === "string" ? g : "px-folder";
}

function parentOf(path) {
  if (!path || path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function baseName(path) {
  if (path === "/") return "PC";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || path;
}

// Proper ancestors of `path`, root-first.
// '/Home/Documents' -> ['/', '/Home'].
function ancestorsOf(path) {
  const out = [];
  let p = path;
  while (p && p !== "/") {
    p = parentOf(p);
    out.unshift(p);
  }
  return out;
}

/**
 * @param {{ onNavigate?: (path: string) => void }} [opts]
 * @returns {{ el: HTMLElement, setCurrentPath: (p: string) => Promise<void>, destroy: () => void }}
 */
export function createFilerTree({ onNavigate } = {}) {
  const rootNode = {
    id: "/",
    label: "PC",
    icon: "px-computer",
    children: /** @type {any[]} */ ([]),
  };
  /** @type {Map<string, any>} */
  const nodesById = new Map([["/", rootNode]]);
  const loaded = new Set(); // folder ids whose children were fetched
  const expanded = new Set(["/"]); // expanded folder ids (root open by default)
  let currentPath = "/";
  let destroyed = false;

  const treeEl = /** @type {any} */ (
    Tree({
      expanded,
      onSelect: ({ id }) => {
        if (id) onNavigate?.(id);
      },
      onToggle: async ({ id, expanded: isExp }) => {
        if (isExp) {
          expanded.add(id);
          await ensureLoaded(id);
        } else expanded.delete(id);
        if (!destroyed) rerender();
      },
    })
  );
  // Was `.cb-filer-tree` — flex-fill the sidebar's column slot, with
  // --cb-tree-branch-weight: normal overriding the widget's default bold
  // branch label (folders read uniformly here — the twist + folder icon
  // already signal which rows expand). Applied imperatively because Tree
  // is constructed OUTSIDE any active pc-ui render context here, so a
  // `style: {}` prop wouldn't get its per-window emotion class generated.
  Object.assign(treeEl.style, {
    flex: "1 1 auto",
    minWidth: "0",
    minHeight: "0",
    padding: "4px 0",
  });
  treeEl.style.setProperty("--cb-tree-branch-weight", "normal");

  // Fetch a folder's subfolders as Tree nodes, probing one level deep
  // so childless folders render as leaves and folders with subfolders get
  // an (initially empty) children array => an expandable branch.
  async function fetchChildren(path) {
    let items = [];
    try {
      items = await vfsList(path);
    } catch {
      return [];
    }
    const folders = items
      .filter((e) => e.type === "folder")
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    return Promise.all(
      folders.map(async (e) => {
        const node = { id: e.path, label: e.name || baseName(e.path), icon: folderIcon(e) };
        let hasSub = false;
        try {
          hasSub = (await vfsList(e.path)).some((c) => c.type === "folder");
        } catch {}
        if (hasSub) node.children = [];
        return node;
      }),
    );
  }

  async function ensureLoaded(path) {
    const node = nodesById.get(path);
    if (!node || loaded.has(path) || !Array.isArray(node.children)) return;
    const kids = await fetchChildren(path);
    if (destroyed) return;
    node.children = kids;
    for (const k of kids) nodesById.set(k.id, k);
    loaded.add(path);
  }

  function rerender() {
    treeEl.setExpanded(expanded);
    treeEl.setNodes([rootNode]);
    treeEl.setValue(currentPath);
  }

  // Expand every ancestor of `path` (loading children as needed) so the
  // row for `path` becomes visible.
  async function reveal(path) {
    for (const anc of ancestorsOf(path)) {
      await ensureLoaded(anc);
      if (destroyed) return;
      expanded.add(anc);
    }
  }

  async function setCurrentPath(path) {
    path = path || "/";
    const changed = path !== currentPath;
    currentPath = path;
    await reveal(path);
    if (!destroyed && changed) rerender();
  }

  // Rebuild the children of every currently-expanded folder so external
  // VFS changes (new / renamed / removed subfolders) surface, preserving
  // expansion wherever the folder still exists.
  async function reload() {
    const keepExpanded = new Set(expanded);
    nodesById.clear();
    nodesById.set("/", rootNode);
    rootNode.children = [];
    loaded.clear();
    const queue = ["/"]; // BFS: load a parent before deciding
    while (queue.length) {
      // whether to descend into it
      const path = /** @type {string} */ (queue.shift());
      await ensureLoaded(path);
      if (destroyed) return;
      const node = nodesById.get(path);
      if (node && Array.isArray(node.children)) {
        for (const k of node.children) if (keepExpanded.has(k.id)) queue.push(k.id);
      }
    }
    for (const id of Array.from(expanded)) if (!nodesById.has(id)) expanded.delete(id);
    if (!destroyed) rerender();
  }

  let reloadTimer = /** @type {any} */ (null);
  function scheduleReload() {
    if (reloadTimer || destroyed) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      reload();
    }, 120);
  }

  // Only structural changes to an already-expanded folder affect the tree.
  // A plain write is statted so file saves (which never show in a
  // folder-only tree) don't churn it.
  const unsub = vfsSubscribe("/", async (evt) => {
    if (destroyed) return;
    const paths = evt.kind === "move" ? [evt.from, evt.to] : [evt.path];
    if (!paths.some((p) => p && loaded.has(parentOf(p)))) return;
    if (evt.kind === "move" || evt.kind === "remove") {
      scheduleReload();
      return;
    }
    try {
      const s = await vfsStat(evt.path);
      if (s && s.type === "folder") scheduleReload();
    } catch {}
  });

  function destroy() {
    destroyed = true;
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    unsub?.();
  }

  // Initial population (root expanded).
  (async () => {
    await ensureLoaded("/");
    if (!destroyed) rerender();
  })();

  return { el: treeEl, setCurrentPath, destroy };
}
