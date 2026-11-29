// Disk Usage view — Baobab-style analyzer window on the sdk/gui toolkit:
// a toolbar slot (scan-root select + the Rescan command), a SplitView with the folder
// tree-table on the left and the sunburst Canvas on the right, and a
// statusbar narrating scans/hover. All data logic lives in store.ts /
// usage-model.ts; this file only wires widgets to signals.

import {
  Box,
  Icon,
  Select,
  SplitView,
  DataTable,
  StatusBar,
  EmptyState,
  Canvas,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  Text,
  ToolbarItem,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import { prefersDark } from "../../sdk/gui/color-scheme.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  formatBytes,
  formatAge,
  flattenVisible,
  ancestorPaths,
  findNode,
  layoutSunburst,
  sunburstGeom,
  arcAtPoint,
  type UsageNode,
  type UsageRow,
  type SunburstArc,
} from "./usage-model.ts";
import {
  SCAN_ROOTS,
  rootNode,
  scanRoot,
  scanning,
  scannedFolders,
  scanError,
  scan,
} from "./store.ts";
import { now } from "../../sdk/std/time.ts";
import { canvasPainterWorker } from "../../sdk/gui/canvas-surface.ts";
import { chartFrame } from "./chart-frame.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";

const MAX_DEPTH = 5;

export interface UsageView {
  rescan(): void;
  dispose(): void;
}

function usageView(cx: ViewCx): { root: Window; rescan: () => void } {
  // ── state ──
  const expanded = signal<ReadonlySet<string>>(new Set());
  const selected = signal<string | null>(null);
  const hovered = signal<string | null>(null); // sunburst hover (a node path)
  const hoverText = signal<string | null>(null);

  const rows = computed<UsageRow[]>(() => {
    const root = rootNode.get();
    return root ? flattenVisible(root, expanded.get()) : [];
  });

  // The sunburst is rooted at the selected FOLDER (Baobab's behavior); a
  // selected file focuses its parent folder; no selection shows the whole
  // scanned tree.
  const focusNode = computed<UsageNode | null>(() => {
    const root = rootNode.get();
    if (!root) return null;
    const sel = selected.get();
    let node = sel ? findNode(root, sel) : null;
    if (node && !node.isFolder) {
      const parents = ancestorPaths(node.path, root.path);
      const parentPath = parents.at(-1);
      node = parentPath ? findNode(root, parentPath) : root;
    }
    return node ?? root;
  });
  const arcs = computed<SunburstArc[]>(() => {
    const focus = focusNode.get();
    return focus
      ? layoutSunburst(focus, {
          maxDepth: MAX_DEPTH,
          dark: prefersDark(environmentOf(cx.window)),
        })
      : [];
  });

  function rescan(): void {
    expanded.set(new Set());
    selected.set(null);
    hovered.set(null);
    hoverText.set(null);
    void scan(scanRoot.get());
  }

  function toggleExpand(path: string): void {
    const next = new Set(expanded.get());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    expanded.set(next);
  }

  /** Select a node from the chart: reveal its row by expanding ancestors. */
  function selectFromChart(node: UsageNode): void {
    const root = rootNode.get();
    if (!root) return;
    const next = new Set(expanded.get());
    for (const p of ancestorPaths(node.path, root.path)) next.add(p);
    expanded.set(next);
    selected.set(node.path);
  }

  // ── toolbar ──
  const rootSelect = new Select(SCAN_ROOTS.map((r) => ({ value: r.value, label: r.label })))
    .value(scanRoot.get())
    .onChange((v) => {
      scanRoot.set(v);
      rescan();
    });
  // Keep both chords claimed during a scan; starting another scan supersedes it.
  const rescanCommand = new Command("usage.rescan", "Rescan")
    .icon("reload")
    .group("Scan")
    .shortcut("mod+r", "f5")
    .onRun(rescan);
  cx.window.addCommand(rescanCommand);
  cx.window.titleCommands([]);
  const totalLabel = new Text()
    .size(14)
    .foreground(fg(0.6))
    .nowrap()
    .bindText(
      computed(() => {
        const root = rootNode.get();
        return root ? `${formatBytes(root.size)} · ${String(root.items)} items` : "";
      }),
    );
  cx.window.addToolbarItem(new ToolbarItem("usage.root", "Scan Root").content(rootSelect));
  cx.window.addToolbarItem(new ToolbarItem("usage.total", "Total").content(totalLabel));
  cx.window.toolbar(["usage.root", "usage.rescan", "flexible-space", "usage.total"], {
    id: "main",
  });

  // ── folder tree-table ──
  function nameCell(row: UsageRow): Box {
    const cell = new Box()
      .flexRow()
      .gap(5)
      .minW(0)
      .padL(row.depth * 14);
    const twisty = new Box().flexNone().inlineFlex().justify("center").w(14).h(14);
    if (row.expandable) {
      twisty
        .child(new Icon(row.expanded ? "chevron-down" : "chevron-right").w(12).h(12))
        .cursor("pointer")
        .ariaLabel(row.expanded ? "Collapse" : "Expand")
        .onClick(() => {
          toggleExpand(row.node.path);
          return { type: "consume" };
        });
    }
    cell.child(twisty);
    if (row.depth > 0) {
      // The Baobab %-of-parent pill: a tinted bar behind the number.
      const pct = Math.round(row.frac * 100);
      const pill = new Box()
        .relative()
        .flexNone()
        .w(38)
        .h(15)
        .background(fg(0.08))
        .child(
          new Box()
            .absolute()
            .left(0)
            .top(0)
            .bottom(0)
            .w(Math.round(row.frac * 38))
            .background(accent(0.35)),
        )
        .child(
          new Text()
            .relative()
            .size(12)
            .align("center")
            .lineHeight("15px")
            .tabularNums()
            .text(String(pct) + " %"),
        );
      cell.child(pill);
    }
    cell.child(new Icon(row.node.isFolder ? "folder" : "file").w(13).h(13).flexNone());
    cell.child(
      new Text()
        .style("inline")
        .nowrap()
        .ellipsis()
        .text(row.node.name || row.node.path),
    );
    return cell;
  }

  const rowsByPath = new Map<string, UsageRow>();
  const table = new DataTable()
    .columns([
      { id: "name", header: "Folder", minWidth: 160 },
      { id: "size", header: "Size", width: 76, align: "right" },
      { id: "items", header: "Contents", width: 78, align: "right" },
      { id: "modified", header: "Modified", width: 84, align: "right" },
    ])
    .bindData(
      computed(() => {
        const current = selected.get();
        rowsByPath.clear();
        return rows.get().map((r) => {
          rowsByPath.set(r.node.path, r);
          return {
            id: r.node.path,
            cells: [
              nameCell(r),
              formatBytes(r.node.size),
              r.node.isFolder ? `${String(r.node.items)} items` : "—",
              formatAge(r.node.modifiedAt, now()),
            ],
            sortKeys: [r.node.name, r.node.size, r.node.items, r.node.modifiedAt ?? 0],
            selected: r.node.path === current,
          };
        });
      }),
    )
    .rowSelection()
    .onRowClick(({ id }) => {
      selected.set(id);
    })
    .onRowDblClick((id) => {
      if (rowsByPath.get(id)?.expandable) toggleExpand(id);
    });

  const tablePane = new Box()
    .flexCol()
    .minW(0)
    .minH(0)
    .child(table)
    .child(
      new EmptyState()
        .bindText(
          computed(() =>
            scanError.get()
              ? `Scan failed: ${String(scanError.get())}`
              : scanning.get()
                ? "Scanning…"
                : "No data — press Rescan.",
          ),
        )
        .bindVisible(computed(() => rows.get().length === 0)),
    )
    .relative();

  // ── sunburst ──
  // The rings draw in the chart's painter worker (chart-worker.ts): post it
  // a frame whenever what it shows changes, and ask for a Paint. Its size is
  // kept here only for hit testing, in the same CSS pixels it draws in.
  const chartSize = signal({ w: 1, h: 1 });
  const chart = new Canvas()
    .grow()
    .minH(0)
    .minW(0)
    .onResize(({ width, height }) => {
      chartSize.set({ w: Math.max(1, Math.round(width)), h: Math.max(1, Math.round(height)) });
    });
  const chartWorker = canvasPainterWorker(chart, new URL("./chart-worker.ts", import.meta.url));
  effect(() => {
    chartWorker.post(
      chartFrame(
        arcs.get(),
        focusNode.get(),
        hovered.get(),
        selected.get(),
        prefersDark(environmentOf(cx.window)),
        MAX_DEPTH,
      ),
    );
    chart.refresh();
  });

  function chartHit(x: number, y: number): SunburstArc | "hub" | null {
    const size = chartSize.get();
    // Offset/ClickInfo coords are CSS px — same space as sunburstGeom.
    const geom = sunburstGeom(size.w, size.h, MAX_DEPTH);
    return arcAtPoint(arcs.get(), geom, x, y);
  }
  chart.onPointer((point) => {
    if (point.phase === "leave") {
      hovered.set(null);
      hoverText.set(null);
      return;
    }
    if (point.phase !== "move" && point.phase !== "enter") return;
    const hit = chartHit(point.clientX - point.bounds.left, point.clientY - point.bounds.top);
    if (hit === "hub" || hit == null) {
      hovered.set(null);
      hoverText.set(hit === "hub" ? "Click to focus the parent folder" : null);
      return;
    }
    hovered.set(hit.node.path);
    const focus = focusNode.get();
    const pct = focus && focus.size > 0 ? Math.round((hit.node.size / focus.size) * 100) : 0;
    hoverText.set(`${hit.node.path} — ${formatBytes(hit.node.size)} (${String(pct)}%)`);
  });
  chart.onClick((e) => {
    const hit = chartHit(e.clientX - e.bounds.left, e.clientY - e.bounds.top);
    if (hit === "hub") {
      // Go up: select the focus node's parent (or clear at the scan root).
      const root = rootNode.get();
      const focus = focusNode.get();
      if (!root || !focus || focus.path === root.path) return;
      const parents = ancestorPaths(focus.path, root.path);
      const parent = parents[parents.length - 1] ?? root.path;
      selected.set(parent === root.path ? null : parent);
    } else if (hit) {
      selectFromChart(hit.node);
    }
  });

  const chartPane = new Box().flexCol().grow().minW(0).minH(0).p(4).child(chart);

  const split = new SplitView(tablePane, chartPane, {
    persistKey: "usage.split.w",
    defaultPx: 460,
    min: 240,
    max: 760,
  });

  // ── statusbar ──
  const status = new StatusBar().child(
    new Text()
      .selectable()
      .nowrap()
      .ellipsis()
      .bindText(
        computed(() => {
          if (scanning.get()) return `Scanning… ${String(scannedFolders.get())} folders`;
          const hov = hoverText.get();
          if (hov) return hov;
          const root = rootNode.get();
          if (!root) return "Ready";
          const sel = selected.get();
          const node = sel ? findNode(root, sel) : null;
          if (node) {
            return `${node.path} — ${formatBytes(node.size)}${node.isFolder ? ` · ${String(node.items)} items` : ""}`;
          }
          return `${root.name}: ${formatBytes(root.size)} · ${String(root.items)} items`;
        }),
      ),
  );

  const win = cx.window;
  win.fill().background(bgWindow()).foreground(fg()).child(split).child(status);

  return { root: win, rescan };
}

export function buildUsageView(window: Window): UsageView {
  const {
    handle: { rescan },
    dispose,
  } = mountView(window, usageView);
  return { rescan, dispose };
}
