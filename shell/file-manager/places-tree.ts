import { desktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
// Shared "Locations" tree store — the places sidebar model used by BOTH
// Filer (apps/filer/) and the open/save file picker (js/file-picker →
// its toolkit port). Folders only, lazily loaded on expand; emitted as plain
// TreeNodeData the toolkit `Tree` widget renders.
//
// Hierarchy (a FOREST, not a single root):
//   PC                 the local machine — its fixed volumes only
//     Home / Apps / System
//   Neighbors          promoted sibling of PC (netFS)
//   <Volume>…          every removable/mounted volume (discs, guest 9p), promoted
//   Host               persistent slot for a host-computer folder (File System
//                      Access API): a placeholder until picked, then the mount
//
// Promotion is flag-driven off the mount table (listMounts + isEjectable +
// isHostMount) — no hardcoded volume list. A disc mounted at /Discs/<name>
// promotes the volume itself; its synthetic /Discs container is hidden from
// PC's children.

import { hiddenFilesShown, shownEntries } from "../../sdk/system/files/hidden.ts";
import {
  stat as vfsStat,
  listMounts,
  isEjectable,
  watch as vfsWatch,
  type FileChange,
  type FileWatch,
} from "../../sdk/system/files.ts";
import { listForView } from "../../sdk/system/files/internal/files-binding.ts";
import type { FileEntry } from "../../sdk/system/files/internal/entries.ts";
import { glyphForEntry, type GlyphSpec } from "../../sdk/system/icons.ts";
import type { TreeNodeGlyph } from "../../sdk/gui/lists.ts";
import {
  supportsHostMounts,
  mountHostFolder,
  isHostMount,
} from "../../sdk/system/files/internal/host-mount.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import type { DialogParent } from "../../sdk/system/dialog.ts";
import { readLocalStorage } from "../../sdk/platform/storage.ts";
import { createLateAnswers } from "../../sdk/platform/late-answers.ts";
import {
  ensureMounted,
  hostAt,
  mountedVolumes,
  volumeAt,
  type NeighborMountedVolume,
} from "../../sdk/system/neighbors/internal/service.ts";
import { effect, untrack } from "../../sdk/std/signal.ts";
import { openFileDevice, openFileServer, reachFileServer, statInTime } from "./file-server.ts";
import { fileServersHost, type FileServer } from "../../sdk/platform/file-servers.ts";

// localStorage["yore.files.placesDebug"]="1" traces every load, reveal,
// rebuild and change the Locations tree store makes ([places-tree]).
function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.files.placesDebug") === "1") console.log("[places-tree]", ...args);
}

export interface TreeNodeData {
  id: string;
  label: string;
  icon?: string;
  glyph?: TreeNodeGlyph;
  /** Dim words at the row's end, which stay when the label is cut off. */
  detail?: string;
  children?: TreeNodeData[];
}

const NEIGHBORS_MOUNT = "/Neighbors";
/** Where the neighbors are: Yore's own folder for them, or the one the
 *  computer mounts (yore-netd's, on Linux). */
const neighborsMounts = (): string[] =>
  listMounts()
    .filter((m) => m.path === NEIGHBORS_MOUNT || m.backend === "neighbors")
    .map((m) => m.path);
const HOST_ICON = "px-monitor";
/** Sentinel node id for the Host slot while no host folder is mounted.
 *  Selecting it opens the folder picker instead of navigating. */
export const HOST_SLOT_ID = "places:host";

export function isHostSlotId(id: string): boolean {
  return id === HOST_SLOT_ID;
}

/** A mounted neighbor volume's row among the sidebar's volumes. It is an
 *  entry point, not a second place: choosing it goes to the volume's one
 *  path, /Neighbors/<host>/<volume>, where the same files are. */
const NEIGHBOR_VOLUME_PREFIX = "places:neighbor-volume:";

export { connectServer, connectsServers } from "./file-server.ts";

/** A file server's row while it is no folder here: choosing it connects. */
const SERVER_PREFIX = "places:server:";
/** What its row says beside its name. */
const STATE_WORDS: Readonly<Partial<Record<FileServer["state"], string>>> = {
  connecting: "connecting…",
  closing: "sending…",
  lost: "offline",
};
const detailOfServer = ({ state }: FileServer): Pick<TreeNodeData, "detail"> => {
  const detail = STATE_WORDS[state];
  return detail === undefined ? {} : { detail };
};
const iconOfServer = ({ what }: FileServer) => (what === "device" ? "px-smartphone" : "px-server");

const fileServers = (): readonly FileServer[] => fileServersHost()?.read() ?? [];
const serverOf = (id: string): FileServer | undefined =>
  id.startsWith(SERVER_PREFIX)
    ? fileServers().find((each) => SERVER_PREFIX + each.id === id)
    : undefined;

type HeldServer = FileServer & { readonly path: string };
const isHeld = (server: FileServer): server is HeldServer => server.path !== null;
/** The file server whose folder here `path` is, or is in. */
const serverHolding = (path: string): HeldServer | undefined =>
  fileServers()
    .filter(isHeld)
    .find((each) => path === each.path || path.startsWith(`${each.path}/`));

/** The canonical path a sidebar volume row stands for, or null. */
export function neighborVolumePathOf(id: string): string | null {
  return id.startsWith(NEIGHBOR_VOLUME_PREFIX) ? id.slice(NEIGHBOR_VOLUME_PREFIX.length) : null;
}

function glyphName(icon: string): `px-${string}` {
  return icon.startsWith("px-") ? (icon as `px-${string}`) : "px-hdd";
}

function neighborVolumeNode(v: NeighborMountedVolume): TreeNodeData {
  return {
    id: NEIGHBOR_VOLUME_PREFIX + v.path,
    label: v.name,
    ...iconFields(v.readOnly ? { base: glyphName(v.icon), overlay: "px-lock" } : glyphName(v.icon)),
  };
}

/** Whether the tree may list a folder's subfolders to decide its disclosure
 *  triangle. Never below /Neighbors: listing a host or a remote folder is a
 *  network request per row (expanding Neighbors used to ask every host for
 *  its shares, and again on every roster change), and for a host that needs
 *  a session it is a listing that cannot answer. Folders there always show a
 *  triangle; expanding one lists it. */
export function probesForChildren(path: string): boolean {
  const servers = fileServers().flatMap((each) => (each.path === null ? [] : [each.path]));
  return ![NEIGHBORS_MOUNT, ...neighborsMounts(), ...servers].some(
    (mount) => path === mount || path.startsWith(mount + "/"),
  );
}

/** Whether an explicit open of `path` should go through the Neighbors
 *  service first: a host's own folder in any state but "connected" (or
 *  already connecting), or a volume's own folder — mounting one that is
 *  already mounted sends nothing but adds the user's hold. */
function needsOpening(path: string): boolean {
  const host = hostAt(path);
  if (!host) return false;
  if (host.path === path) return host.state !== "connected" && host.state !== "connecting";
  const volume = volumeAt(path);
  return !!volume && host.path + (volume.root ?? "/" + volume.name) === path;
}

function parentOf(path: string): string {
  if (path === "/") return "/";
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

// Leaf label for a mount root: "/Discs/LINUX" → "LINUX", "/Neighbors" → "Neighbors".
function pathLeaf(path: string): string {
  if (path === "/") return "Yore Computer";
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1) || path;
}

function folderIcon(entry: Parameters<typeof glyphForEntry>[0]): GlyphSpec {
  return glyphForEntry(entry) ?? "px-folder";
}

// A Tree node takes a plain glyph name or a composed glyph.
function iconFields(spec: GlyphSpec): Pick<TreeNodeData, "icon" | "glyph"> {
  if (typeof spec === "string") return { icon: spec };
  const { base, inside, overlay, img } = spec;
  return { glyph: { base, inside, overlay, img } };
}

// ── Mount classification ──────────────────────────────────────────────────

interface MountSplit {
  network: string[]; // the netFS mount(s)
  volumes: string[]; // removable, non-host, non-neighbors mounts (sorted by label)
  hostMount: string | null; // the active host-folder mount, if any
}

function classifyMounts(): MountSplit {
  const paths = listMounts().map((m) => m.path);
  const network = neighborsMounts();
  const hostMount = paths.find((p) => isHostMount(p)) ?? null;
  const volumes = paths
    .filter((p) => !network.includes(p) && isEjectable(p) && !isHostMount(p))
    .sort((a, b) => pathLeaf(a).localeCompare(pathLeaf(b)));
  return { network, volumes, hostMount };
}

// The set of mount paths lifted OUT of PC's children (promoted to top level, or
// the host mount the Host slot owns). A child of "/" is hidden from PC when it
// IS one of these or only exists as their container (/Discs → /Discs/LINUX).
function promotedPaths(): string[] {
  const { network, volumes, hostMount } = classifyMounts();
  return [...network, ...volumes, ...(hostMount ? [hostMount] : [])];
}

export interface TreeStoreController {
  /** The top-level forest: PC first, then Neighbors / volumes / Host. */
  roots(): TreeNodeData[];
  expanded(): Set<string>;
  ensureLoaded(path: string): Promise<void>;
  toggle(path: string, expand: boolean): Promise<void>;
  reveal(path: string): Promise<void>;
  setCurrentPath(path: string): Promise<void>;
  /** Resolve a selected node id to the path to navigate to. Normal nodes
   *  return their id; the Host slot runs the folder picker and returns the new
   *  mount path (or null on cancel/failure). */
  activate(id: string): Promise<string | null>;
  /** Open the right-click menu for a node — the same folder-icon menu Filer
   *  uses (Open / New alias / Eject / Info), or a Connect item for the Host
   *  slot. `onOpen(path)` is invoked when the user picks Open (or mounts). */
  openNodeMenu(x: number, y: number, id: string, onOpen: (path: string) => unknown): Promise<void>;
  destroy(): void;
}

/** The rows of a tree, as far as they are listed. */
interface Forest {
  roots: TreeNodeData[];
  readonly nodes: Map<string, TreeNodeData>;
  /** The folders whose items are among them. */
  readonly loaded: Set<string>;
}

function newForest(): Forest {
  const computer: TreeNodeData = {
    id: "/",
    label: "Yore Computer",
    icon: "px-computer",
    children: [],
  };
  return { roots: [computer], nodes: new Map([["/", computer]]), loaded: new Set() };
}

export function createTreeStore(opts: {
  onChange: () => void;
  /** The window this tree is shown in, read lazily — a host mounts its tree
   *  before its own window resolves. The icon menu's dialogs and a neighbor's
   *  sign-in are sheets on it, matching the folder body's menu. */
  parent?: () => DialogParent;
}): TreeStoreController {
  const connectParent = (): DialogParent => opts.parent?.() ?? null;
  /** What is shown. */
  let forest = newForest();
  /** What a rebuild lists meanwhile: it is shown when it is whole. */
  let next: Forest | null = null;
  /** The folder being listed for the tree. What changes in it now may come too
   *  late for the listing. */
  let listing: string | null = null;
  /** The loaded folders, each watched on its disk too. `treeWatch` hears what is
   *  told of them: these only have it looked for. */
  const watches = new Map<string, FileWatch>();
  function watchLoaded(path: string): void {
    if (!destroyed && !watches.has(path))
      watches.set(
        path,
        vfsWatch(path, () => {}, { itemsOnly: true }),
      );
  }
  function dropWatches(): void {
    for (const [path, watch] of watches)
      if (destroyed || !forest.loaded.has(path)) {
        watches.delete(path);
        watch.cancel();
      }
  }
  const expanded = new Set<string>(["/"]);
  let destroyed = false;
  const closed = new AbortController();

  // Loads, reveals, expands and rebuilds run ONE AT A TIME. They all mutate
  // the same node map, and a rebuild replaces it by one with fresh
  // node objects: interleaved, a reveal's listing of the home folder landed on a node
  // the rebuild had already replaced, home was marked loaded and expanded,
  // and the tree showed Home open with nothing under it (the file picker
  // opening on /Home/Documents/Wrench, and Filer, both reveal while the boot
  // rebuild is still listing). In order, every step sees the nodes the step
  // before it left.
  let queue: Promise<unknown> = Promise.resolve();
  function serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  }

  function isPromotedFromRoot(childPath: string): boolean {
    return promotedPaths().some((p) => p === childPath || p.startsWith(childPath + "/"));
  }

  // Which top-level root owns `path` — the longest promoted-mount prefix, else
  // "/" (PC). Reveal computes ancestors relative to this so a promoted volume's
  // subtree expands from its own root instead of walking up to "/".
  function ownerRoot(path: string): string {
    let best = "/";
    for (const p of promotedPaths()) {
      if ((path === p || path.startsWith(p + "/")) && p.length > best.length) best = p;
    }
    return best;
  }

  function ancestorsOf(path: string): string[] {
    const owner = ownerRoot(path);
    const out: string[] = [];
    let p = path;
    while (p !== owner && p !== "/") {
      p = parentOf(p);
      out.unshift(p);
      if (p === owner) break;
    }
    return out;
  }

  /** Whether folders have folders in them. */
  const hasFolders = createLateAnswers<boolean>();
  async function hasFolder(entry: FileEntry): Promise<boolean> {
    // One that does not answer is not asked for what is in it, too.
    if (entry["isLate"] === true) return true;
    try {
      const items = shownEntries(await listForView(entry.path as string));
      return items.some((item) => item.type === "folder");
    } catch {
      return false;
    }
  }

  async function fetchChildren(path: string): Promise<TreeNodeData[]> {
    let items: FileEntry[] = [];
    try {
      items = shownEntries(await listForView(path));
    } catch {
      return [];
    }
    const folders = items
      .filter((e) => e.type === "folder" && !isPromotedFromRoot(e.path as string))
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    if (!probesForChildren(path)) {
      // A volume that is not mounted has nothing to expand into.
      return folders.map((e) => ({
        id: e.path as string,
        label: e.name || pathLeaf(e.path as string),
        ...iconFields(folderIcon(e)),
        ...(e.volume === true && e.mounted === false ? {} : { children: [] }),
      }));
    }
    // One that does not say holds up none of the others: it may have some.
    const answers = await hasFolders.ask(
      folders.map((e) => ({ key: e.path as string, ask: () => hasFolder(e) })),
    );
    return folders.map((e, index) => {
      const answer = answers[index];
      return {
        id: e.path as string,
        label: e.name || pathLeaf(e.path as string),
        ...iconFields(folderIcon(e)),
        ...(answer && "value" in answer && !answer.value ? {} : { children: [] }),
      };
    });
  }

  // Build a top-level node for a mounted volume (icon from its root xattrs;
  // children lazily loaded on expand like any node).
  async function buildMountRoot(path: string, label: string): Promise<TreeNodeData> {
    const server = fileServers().find((each) => each.path === path);
    if (server) {
      // Not asked: one that does not answer would hold up the whole tree.
      return {
        id: path,
        label,
        icon: iconOfServer(server),
        ...detailOfServer(server),
        ...(server.state === "lost" ? {} : { children: [] }),
      };
    }
    let icon: GlyphSpec = "px-folder";
    try {
      const s = await vfsStat(path);
      icon = folderIcon(s);
    } catch {
      /* ignore */
    }
    const node: TreeNodeData = { id: path, label, ...iconFields(icon) };
    if (!probesForChildren(path)) {
      // Don't probe the /Neighbors root for children just to draw a
      // disclosure triangle: listing it is a "browse" that every neighbor
      // source may answer by bringing its network up (YoreNet dials — see
      // sdk/system/neighbors/internal/sources.ts's browse()), so probing
      // here would dial merely because a Filer window opened. It's always
      // expandable; hosts load when the user expands it.
      node.children = [];
      return node;
    }
    let hasSub = false;
    try {
      hasSub = shownEntries(await listForView(path)).some((c) => c.type === "folder");
    } catch {
      /* ignore */
    }
    if (hasSub) node.children = [];
    return node;
  }

  async function ensureLoaded(path: string, { nodes, loaded } = forest): Promise<void> {
    const node = nodes.get(path);
    if (!node || loaded.has(path) || !Array.isArray(node.children)) {
      dbg("ensureLoaded skip", path, { node: !!node, loaded: loaded.has(path) });
      return;
    }
    dbg("ensureLoaded fetch", path);
    watchLoaded(path);
    listing = path;
    const kids = await fetchChildren(path);
    listing = null;
    if (destroyed) return;
    dbg("ensureLoaded done", path, kids.map((k) => k.id).join(","));
    node.children = kids;
    for (const k of kids) nodes.set(k.id, k);
    loaded.add(path);
  }

  async function toggle(path: string, expand: boolean): Promise<void> {
    if (expand) {
      expanded.add(path);
      // Expanding a host or a share is opening it: connect or mount. The
      // change relists the tree (the watch below), which loads it then.
      if (needsOpening(path)) void ensureMounted(path, { parent: connectParent() });
      await ensureLoaded(path);
    } else expanded.delete(path);
    if (!destroyed) opts.onChange();
  }

  async function reveal(path: string): Promise<void> {
    dbg("reveal", path, ancestorsOf(path));
    for (const anc of ancestorsOf(path)) {
      await ensureLoaded(anc);
      if (destroyed) return;
      expanded.add(anc);
    }
  }

  let currentPath = "/";
  async function setCurrentPath(path: string): Promise<void> {
    const p = path || "/";
    const changed = p !== currentPath;
    currentPath = p;
    await reveal(p);
    dbg("setCurrentPath", p, { changed }, describe());
    if (!destroyed && changed) opts.onChange();
  }

  // Rebuild the whole forest (PC + promoted roots + Host slot) and reload the
  // previously-expanded subtrees. Runs at boot and on every mount/unmount. What
  // is shown stays until all of it is listed: that may take seconds.
  async function rebuild(): Promise<void> {
    const listed = newForest();
    next = listed;
    try {
      await list(listed);
      if (destroyed) return;
      forest = listed;
    } finally {
      next = null;
    }
    for (const id of Array.from(expanded)) if (!forest.nodes.has(id)) expanded.delete(id);
    dropWatches();
    dbg("rebuild done", describe());
    opts.onChange();
  }

  async function list(into: Forest): Promise<void> {
    const { roots, nodes } = into;
    const keepExpanded = new Set(expanded);
    dbg("rebuild start", [...keepExpanded]);
    const { network, volumes, hostMount } = classifyMounts();
    for (const p of [...network, ...volumes]) {
      const node = await buildMountRoot(p, network.includes(p) ? "Neighbors" : pathLeaf(p));
      if (destroyed) return;
      nodes.set(p, node);
      roots.push(node);
    }
    // Mounted neighbor volumes sit with the other volumes, as entry points
    // to their place under Neighbors.
    for (const v of mountedVolumes.get()) {
      const node = neighborVolumeNode(v);
      nodes.set(node.id, node);
      roots.push(node);
    }
    for (const server of fileServers()) {
      if (server.path !== null) continue;
      const node: TreeNodeData = {
        id: SERVER_PREFIX + server.id,
        label: server.label,
        icon: iconOfServer(server),
        ...detailOfServer(server),
      };
      nodes.set(node.id, node);
      roots.push(node);
    }
    if (supportsHostMounts()) {
      if (hostMount) {
        const node = await buildMountRoot(hostMount, "Host");
        if (destroyed) return;
        nodes.set(hostMount, node);
        roots.push(node);
      } else {
        const slot: TreeNodeData = { id: HOST_SLOT_ID, label: "Host", icon: HOST_ICON };
        nodes.set(HOST_SLOT_ID, slot);
        roots.push(slot);
      }
    }

    for (const r of roots) {
      const queue = [r.id];
      while (queue.length) {
        const path = queue.shift() as string;
        if (path === "/" || keepExpanded.has(path)) {
          await ensureLoaded(path, into);
          if (destroyed) return;
        }
        const node = nodes.get(path);
        if (node && Array.isArray(node.children)) {
          for (const k of node.children) if (keepExpanded.has(k.id)) queue.push(k.id);
        }
      }
    }
  }

  /** Whoever asks for a server while it is being asked waits for the same. */
  const reaching = new Map<string, Promise<boolean>>();
  function reaches(server: HeldServer): Promise<boolean> {
    let asked = reaching.get(server.id);
    if (!asked) {
      asked = reachFileServer(server, connectParent(), closed.signal).finally(() => {
        reaching.delete(server.id);
      });
      reaching.set(server.id, asked);
    }
    return asked;
  }

  async function activate(id: string): Promise<string | null> {
    if (id === HOST_SLOT_ID) {
      try {
        return (await mountHostFolder()) ?? null;
      } catch (err) {
        console.error("[places-tree] host mount failed:", err);
        return null;
      }
    }
    const server = serverOf(id);
    if (server)
      return server.what === "device"
        ? openFileDevice(server, connectParent())
        : openFileServer(server.id, connectParent(), server);
    const volumePath = neighborVolumePathOf(id);
    if (volumePath) {
      // A sidebar volume row is mounted already; choosing it adds the
      // user's hold (no request) in case only a program held it.
      void ensureMounted(volumePath, { parent: connectParent() });
      return volumePath;
    }
    // Choosing a neighbor host or share in the sidebar opens it: connect or
    // mount (the folder view shows "Connecting…" meanwhile). Reveal and
    // rebuild never do.
    if (needsOpening(id)) void ensureMounted(id, { parent: connectParent() });
    const held = serverHolding(id);
    if (held && !(await reaches(held))) return null;
    return id;
  }

  async function openNodeMenu(
    x: number,
    y: number,
    id: string,
    onOpen: (path: string) => unknown,
  ): Promise<void> {
    if (id === HOST_SLOT_ID) {
      const { openMenu } = await import("../../sdk/gui/menu.ts");
      openMenu(
        {
          menu: new Menu().add(
            new Menu("Connect Host Folder…").icon(HOST_ICON).onClick(() => {
              return activate(id).then((p) => {
                if (p) return onOpen(p);
                return;
              });
            }),
          ),
          x,
          y,
        },
        desktopEnvironment(),
      );
      return;
    }
    const server = serverOf(id);
    if (server) {
      const { openMenu } = await import("../../sdk/gui/menu.ts");
      const isDevice = server.what === "device";
      const menu = new Menu().add(
        new Menu(isDevice ? "Open" : "Connect").icon(iconOfServer(server)).onClick(() =>
          activate(id).then((path) => {
            if (path) return onOpen(path);
            return;
          }),
        ),
      );
      if (!isDevice)
        menu.add(
          new Menu("Remove from Places").icon("px-close").onClick(async () => {
            await fileServersHost()?.forget(server.id);
          }),
        );
      openMenu({ menu, x, y }, desktopEnvironment());
      return;
    }
    const held = serverHolding(id);
    let entry: unknown = null;
    try {
      if (!held) entry = await vfsStat(neighborVolumePathOf(id) ?? id);
      else if (held.state !== "lost") entry = await statInTime(id);
    } catch {
      /* ignore */
    }
    if (!entry && held?.path === id) {
      const [{ openMenu }, { ejectRow }] = await Promise.all([
        import("../../sdk/gui/menu.ts"),
        import("./icon-menu.ts"),
      ]);
      const menu = new Menu()
        .add(
          new Menu("Open").icon(iconOfServer(held)).onClick(() =>
            activate(id).then((path) => {
              if (path) return onOpen(path);
              return;
            }),
          ),
        )
        .add(ejectRow(id, connectParent()));
      openMenu({ menu, x, y }, desktopEnvironment());
      return;
    }
    if (!entry) return;
    const { openIconMenu } = await import("./icon-menu.ts");
    if (typeof entry !== "object") return;
    const value = entry as { id: string; type: string; path: string };
    await openIconMenu(x, y, value, {
      onOpen: () => onOpen(value.path),
      parent: connectParent(),
    });
  }

  // The loaded forest as one line per expanded node: what the tree is given.
  function describe(): string {
    return [...expanded]
      .map(
        (id) => `${id}→[${(forest.nodes.get(id)?.children ?? []).map((c) => c.label).join(",")}]`,
      )
      .join(" ");
  }

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleReload(): void {
    if (reloadTimer || destroyed) return;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      void serialized(rebuild);
    }, 120);
  }

  let hiddenShown = untrack(() => hiddenFilesShown().get());
  const hiddenEffect = effect(() => {
    const now = hiddenFilesShown().get();
    if (now === hiddenShown) return;
    hiddenShown = now;
    scheduleReload();
  });

  async function follow(evt: FileChange): Promise<void> {
    if (destroyed) return;
    if (evt.kind === "lost") {
      scheduleReload();
      return;
    }
    // Mounts/unmounts change the top-level root forest — always rebuild,
    // regardless of whether the (possibly-synthetic) parent is loaded.
    if (evt.kind === "mount" || evt.kind === "unmount") {
      scheduleReload();
      return;
    }
    // (What a rebuild has not listed yet it lists as it is by then.)
    const { loaded } = next ?? forest;
    const paths = evt.kind === "move" ? [evt.from, evt.to] : [evt.path];
    if (!paths.some((p) => p && (loaded.has(parentOf(p)) || listing === parentOf(p)))) return;
    if (evt.kind === "move" || evt.kind === "remove") {
      scheduleReload();
      return;
    }
    try {
      const s = evt.path ? await vfsStat(evt.path) : null;
      if (s && s.type === "folder") scheduleReload();
    } catch {
      /* ignore */
    }
  }
  const treeWatch = vfsWatch("/", follow);

  // The mounted neighbor volumes are rows of their own: a mount or an eject
  // rebuilds the forest, like a disc's.
  let seenMounted = false;
  const stopMountedWatch = effect(() => {
    mountedVolumes.get();
    if (seenMounted) scheduleReload();
    seenMounted = true;
  });

  const stopServersWatch = fileServersHost()?.subscribe(scheduleReload);

  function destroy(): void {
    destroyed = true;
    closed.abort();
    stopServersWatch?.();
    stopMountedWatch();
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    hiddenEffect();
    treeWatch.cancel();
    dropWatches();
  }

  // Initial population — build PC + promoted roots, expand PC.
  void serialized(rebuild);

  return {
    roots: () => forest.roots,
    expanded: () => expanded,
    ensureLoaded: (path) => serialized(() => ensureLoaded(path)),
    toggle: (path, expand) => serialized(() => toggle(path, expand)),
    reveal: (path) => serialized(() => reveal(path)),
    setCurrentPath: (path) => serialized(() => setCurrentPath(path)),
    activate,
    openNodeMenu,
    destroy,
  };
}
