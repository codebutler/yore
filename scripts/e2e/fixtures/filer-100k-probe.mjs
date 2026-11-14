/** @import { Widget } from "../../../sdk/gui/internal/widgets/widget.ts" */
/** @import { FolderViewHandle, FolderEntry } from "../../../shell/file-manager/folder-view.ts" */
/** @import { UiMount } from "../../../sdk/platform/ui-environment.ts" */
/** @typedef {{root:Window,view:FolderViewHandle,grid:IconGrid,mounted:UiMount,entries:FolderEntry[],close:()=>void,renamePending?:Promise<string|null>}} FilerProbe */
import { FileTile } from "../../../sdk/gui/internal/widgets/file-tile.ts";
import { createFolderView } from "../../../shell/file-manager/folder-view.ts";
import { Box } from "../../../sdk/gui/internal/widgets/box.ts";
import { IconGrid } from "../../../sdk/gui/internal/widgets/icon-grid.ts";
import { Window } from "../../../sdk/gui/internal/widgets/window.ts";
import { desktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";

/** @param {Widget} node @returns {number} */
function countWidgets(node) {
  return 1 + node.childNodes.reduce((sum, child) => sum + countWidgets(child), 0);
}

/** @param {Widget} node @returns {IconGrid|null} */
function findGrid(node) {
  if (node instanceof IconGrid) return node;
  for (const child of node.childNodes) {
    const grid = findGrid(child);
    if (grid) return grid;
  }
  return null;
}

/** @param {number} count @param {string} rendererKind */
export async function probeFilerFolder(count, rendererKind) {
  const entries = Array.from({ length: count }, (_, index) => ({
    path: `/Home/Bench/file-${String(index).padStart(6, "0")}.txt`,
    name: `file-${String(index).padStart(6, "0")}.txt`,
    type: "file",
    size: 1024,
  }));
  const root = new Box().w(700).h(500);
  const beforeDomNodes = document.querySelectorAll("*").length;
  const beforeHeap = heapSize();
  /** @type {number[]} */
  const longTasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  observer.observe({ type: "longtask", buffered: false });
  const beforeFrame = await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  const start = performance.now();
  const view = createFolderView({
    path: "/Home/Bench",
    viewMode: "icons",
    entries,
    readOnly: true,
  });
  view.mountInto(root);
  const mounted = desktopEnvironment().mount(root);
  mounted.flush();
  const firstFrameMs = performance.now() - start;
  const afterFrame = await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  const firstFrameGapMs = afterFrame - beforeFrame;
  const firstWidgets = countWidgets(root);
  const firstDomNodes = document.querySelectorAll("*").length - beforeDomNodes;
  const firstHeap = heapSize();
  const grid = findGrid(root);
  if (!grid) throw new Error("Filer icon grid was not built");
  const scrollStart = performance.now();
  grid.revealTile(lastEntry(entries).path);
  mounted.flush();
  const longScrollMs = performance.now() - scrollStart;
  await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const result = {
    count,
    rendererKind,
    firstFrameMs: Math.round(firstFrameMs),
    firstFrameGapMs: Math.round(firstFrameGapMs),
    worstLongTaskMs: Math.round(Math.max(0, ...longTasks)),
    longScrollMs: Math.round(longScrollMs),
    firstWidgets,
    afterScrollWidgets: countWidgets(root),
    firstDomNodes,
    afterScrollDomNodes: document.querySelectorAll("*").length - beforeDomNodes,
    heapDeltaMB:
      beforeHeap === null || firstHeap === null
        ? null
        : Math.round((firstHeap - beforeHeap) / 1048576),
    dpr: devicePixelRatio,
    cores: navigator.hardwareConcurrency,
  };
  mounted.dispose();
  observer.disconnect();
  view.destroy();
  return result;
}

/** Leaves an actual FolderView mounted for visual and rename verification. */
/** @param {number} count */
export function showFilerFolder(count) {
  window.__filerProbe?.close();
  const entries = Array.from({ length: count }, (_, index) => ({
    path: `/Home/Bench/file-${String(index).padStart(6, "0")}.txt`,
    name: `file-${String(index).padStart(6, "0")}.txt`,
    type: "file",
    size: 1024,
  }));
  const root = new Window({ frame: { name: "Filer folder probe", width: 700, height: 500 } });
  const view = createFolderView({
    path: "/Home/Bench",
    viewMode: "icons",
    entries,
    readOnly: true,
  });
  view.mountInto(root);
  const mounted = desktopEnvironment().mount(root);
  root.setVisibility(true);
  mounted.flush();
  const grid = findGrid(root);
  if (!grid) throw new Error("Filer icon grid was not built");
  const close = () => {
    mounted.dispose();
    view.destroy();
    delete window.__filerProbe;
  };
  window.__filerProbe = { root, view, grid, mounted, entries, close };
  return { count, widgets: countWidgets(root), visible: grid.childNodes[0]?.childNodes.length };
}

export function revealAndRenameLast() {
  const fixture = window.__filerProbe;
  if (!fixture) throw new Error("Filer probe was not mounted");
  const { grid, entries, mounted } = fixture;
  const id = lastEntry(entries).path;
  if (!grid.revealTile(id)) throw new Error("revealTile returned false");
  mounted.flush();
  const wrapper = grid.visibleTileWidget(id) ?? grid.tileWidget(id);
  const tile = wrapper?.childNodes[0];
  if (!(tile instanceof FileTile) || tile.lifecycle !== "mounted")
    throw new Error("revealed FileTile was not mounted");
  const pending = tile.beginRename();
  mounted.flush();
  fixture.renamePending = pending;
  return {
    id,
    tileMounted: isMounted(tile),
    activeElement: document.activeElement?.tagName,
  };
}

/** A sustained, one-row-at-a-time Filer scroll with renderer flushes. */
/** @param {number} count @param {number} [steps] */
export async function probeFilerSustained(count, steps = 200) {
  const entries = Array.from({ length: count }, (_, index) => ({
    path: `/Home/Bench/file-${String(index).padStart(6, "0")}.txt`,
    name: `file-${String(index).padStart(6, "0")}.txt`,
    type: "file",
    size: 1024,
  }));
  const status = await import("/sdk/system/sync/internal/status.ts");
  const beforeListeners = status.syncStatusSubscriberCount();
  const root = new Window({ frame: { name: "Filer sustained probe", width: 700, height: 500 } });
  const view = createFolderView({
    path: "/Home/Bench",
    viewMode: "icons",
    entries,
    readOnly: true,
  });
  view.mountInto(root);
  const mounted = desktopEnvironment().mount(root);
  root.setVisibility(true);
  await Promise.resolve();
  await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  mounted.flush();
  const grid = findGrid(root);
  if (!grid) throw new Error("Filer icon grid was not built");
  const initialVisible = grid.childNodes[0]?.childNodes.length ?? 0;
  const columns = new Set(
    grid.childNodes[0]?.childNodes.map((frame) => lengthValue(frame.state.layout.left)) ?? [],
  ).size;
  const initialListeners = status.syncStatusSubscriberCount();
  let built = 0;
  let maxBuiltPerStep = 0;
  let maxListeners = initialListeners;
  const samples = [];
  grid.onTileNeeded(() => {
    built++;
  });
  const firstScrollableRow = Math.max(0, Math.ceil(initialVisible / columns) - 3);
  const start = performance.now();
  for (let step = 1; step <= steps; step++) {
    const before = built;
    const target = Math.min(entries.length - 1, (firstScrollableRow + step - 1) * columns);
    const entry = entries.at(target);
    if (!entry) throw new Error("Filer probe has no target entry");
    grid.revealTile(entry.path);
    mounted.flush();
    maxBuiltPerStep = Math.max(maxBuiltPerStep, built - before);
    const listeners = status.syncStatusSubscriberCount();
    maxListeners = Math.max(maxListeners, listeners);
    if ([1, 2, 5, 10, 50, 100, 200].includes(step))
      samples.push({ step, built, listeners, frames: grid.childNodes[0]?.childNodes.length });
  }
  const elapsedMs = Math.round(performance.now() - start);
  mounted.dispose();
  view.destroy();
  return {
    count,
    steps,
    elapsedMs,
    built,
    maxBuiltPerStep,
    initialVisible,
    initialListeners: initialListeners - beforeListeners,
    maxListeners: maxListeners - beforeListeners,
    finalListeners: status.syncStatusSubscriberCount(),
    samples,
  };
}

/** Chromium's optional nonstandard heap diagnostic is not present in all engines. */
function heapSize() {
  if (!("memory" in performance)) return null;
  const memory = performance.memory;
  if (memory === null || typeof memory !== "object" || !("usedJSHeapSize" in memory)) return null;
  return typeof memory.usedJSHeapSize === "number" ? memory.usedJSHeapSize : null;
}
/** @param {FolderEntry[]} entries */
function lastEntry(entries) {
  const entry = entries.at(-1);
  if (!entry) throw new Error("Filer probe has no entries");
  return entry;
}

/** @param {Widget} tile */
function isMounted(tile) {
  return tile.lifecycle === "mounted";
}
/** @param {Widget["state"]["layout"]["left"]} length */
function lengthValue(length) {
  return length && "value" in length ? length.value : undefined;
}
