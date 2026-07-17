// Disk Usage view — Baobab-style analyzer chrome on the sdk/gui toolkit:
// a toolbar (scan-root select + rescan), a SplitView with the folder
// tree-table on the left and the sunburst Canvas on the right, and a
// statusbar narrating scans/hover. All data logic lives in store.ts /
// usage-model.ts; this file only wires widgets to signals.

import {
  Window,
  Box,
  Span,
  Label,
  Icon,
  Select,
  Spacer,
  Toolbar,
  ToolButton,
  SplitView,
  DataTable,
  StatusBar,
  EmptyState,
  Canvas,
  signal,
  computed,
  accent,
  fg,
  bgWindow,
  prefersDark,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import {
  formatBytes,
  formatAge,
  flattenVisible,
  ancestorPaths,
  layoutSunburst,
  sunburstGeom,
  arcAtPoint,
  BAYER4,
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
import { now } from "../../time.js";

const MAX_DEPTH = 5;

function findNode(node: UsageNode, path: string): UsageNode | null {
  if (node.path === path) return node;
  for (const c of node.children) {
    if (path === c.path || path.startsWith(c.path + "/")) return findNode(c, path);
  }
  return null;
}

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
      node = parents.length ? findNode(root, parents[parents.length - 1]) : root;
    }
    return node ?? root;
  });
  const arcs = computed<SunburstArc[]>(() => {
    const focus = focusNode.get();
    return focus ? layoutSunburst(focus, { maxDepth: MAX_DEPTH, dark: prefersDark() }) : [];
  });

  function rescan(): void {
    expanded.set(new Set());
    selected.set(null);
    hovered.set(null);
    hoverText.set(null);
    void scan(scanRoot.get());
  }
  cx.action("rescan", rescan);
  cx.bindKeys({ "mod+r": "rescan", f5: "rescan" });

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
  const rescanBtn = new ToolButton()
    .child(new Icon("reload"))
    .tooltip("Rescan (Ctrl/⌘+R)")
    .attr("aria-label", "Rescan")
    .bindAttr(
      "disabled",
      computed(() => (scanning.get() ? "" : null)),
    )
    .onClick(cx.listener(() => cx.dispatch("rescan")));
  const totalLabel = new Label()
    .size(14)
    .color(fg(0.6))
    .nowrap()
    .bindText(
      computed(() => {
        const root = rootNode.get();
        return root ? `${formatBytes(root.size)} · ${root.items} items` : "";
      }),
    );
  const toolbar = new Toolbar()
    .child(rootSelect)
    .child(rescanBtn)
    .child(new Spacer())
    .child(totalLabel);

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
        .attr("aria-label", row.expanded ? "Collapse" : "Expand")
        .on("click", (e) => {
          e.stopPropagation();
          toggleExpand(row.node.path);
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
        .bg(fg(0.08))
        .child(
          new Box()
            .absolute()
            .left(0)
            .top(0)
            .bottom(0)
            .w(Math.round(row.frac * 38))
            .bg(accent(0.35)),
        )
        .child(
          new Label()
            .relative()
            .size(12)
            .align("center")
            .lineHeight("15px")
            .tabularNums()
            .text(pct + " %"),
        );
      cell.child(pill);
    }
    cell.child(new Icon(row.node.isFolder ? "folder" : "file").w(13).h(13).flexNone());
    cell.child(
      new Span()
        .nowrap()
        .ellipsis()
        .text(row.node.name || row.node.path),
    );
    return cell;
  }

  const table = new DataTable<UsageRow>()
    .columns([
      {
        id: "name",
        header: "Folder",
        accessor: (r) => r.node.name,
        cell: (r) => nameCell(r),
        minWidth: 160,
      },
      {
        id: "size",
        header: "Size",
        width: 76,
        align: "right",
        accessor: (r) => r.node.size,
        cell: (r) => formatBytes(r.node.size),
      },
      {
        id: "items",
        header: "Contents",
        width: 78,
        align: "right",
        accessor: (r) => r.node.items,
        cell: (r) => (r.node.isFolder ? `${r.node.items} items` : "—"),
      },
      {
        id: "modified",
        header: "Modified",
        width: 84,
        align: "right",
        accessor: (r) => r.node.modifiedAt ?? 0,
        cell: (r) => formatAge(r.node.modifiedAt, now().getTime()),
      },
    ])
    .bindData(rows)
    .rowClass((r) => (r.node.path === selected.get() ? "is-selected" : null))
    .onRowClick((r) => {
      selected.set(r.node.path);
      table.refresh();
    })
    .onRowDblClick((r) => {
      if (r.expandable) toggleExpand(r.node.path);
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
              ? `Scan failed: ${scanError.get()}`
              : scanning.get()
                ? "Scanning…"
                : "No data — press Rescan.",
          ),
        )
        .bindVisible(computed(() => rows.get().length === 0)),
    )
    .relative();

  // ── sunburst ──
  // Dithered fills (the dither-kit look, implemented natively — the React
  // library itself can't run here): each arc paints a 4×4 Bayer halftone of
  // its color over the surface, tiled via createPattern. Patterns are cached
  // by color/density/surface and reused across paints.
  const patternCache = new Map<string, CanvasPattern>();
  function ditherPattern(
    ctx: OffscreenCanvasRenderingContext2D,
    color: string,
    density: number,
    surface: string,
  ): CanvasPattern | null {
    const key = `${color}|${density}|${surface}`;
    let pattern = patternCache.get(key) ?? null;
    if (!pattern) {
      const tile = new OffscreenCanvas(4, 4);
      const tctx = tile.getContext("2d");
      if (!tctx) return null;
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          tctx.fillStyle = BAYER4[y][x] / 16 < density ? color : surface;
          tctx.fillRect(x, y, 1, 1);
        }
      }
      pattern = ctx.createPattern(tile, "repeat");
      if (pattern) patternCache.set(key, pattern);
    }
    return pattern;
  }

  const chart = new Canvas().grow().minH(0).minW(0);
  // The canvas's live CSS-px size, captured from the paint callback — the
  // hit test needs the same box the arcs were laid out in, and apps can't
  // read a widget's element (no-DOM gate).
  let chartSize = { w: 0, h: 0 };
  chart.paint((ctx, size) => {
    chartSize = size;
    const list = arcs.get();
    const focus = focusNode.get();
    const hov = hovered.get();
    const sel = selected.get();
    const dark = prefersDark();
    ctx.clearRect(0, 0, size.w, size.h);
    if (!focus) return;
    const geom = sunburstGeom(size.w, size.h, MAX_DEPTH);
    const gapColor = dark ? "#1c1c1c" : "#ffffff";
    const HALF = Math.PI / 2;
    for (const a of list) {
      const rIn = geom.r0 + (a.ring - 1) * geom.ringW;
      const rOut = rIn + geom.ringW - 1;
      ctx.beginPath();
      ctx.arc(geom.cx, geom.cy, rOut, a.a0 - HALF, a.a1 - HALF);
      ctx.arc(geom.cx, geom.cy, rIn, a.a1 - HALF, a.a0 - HALF, true);
      ctx.closePath();
      const isHov = hov != null && (a.node.path === hov || a.node.path.startsWith(hov + "/"));
      const isSel =
        sel != null &&
        sel !== focus.path &&
        (a.node.path === sel || a.node.path.startsWith(sel + "/"));
      ctx.fillStyle = ditherPattern(ctx, a.color, a.density, gapColor) ?? a.color;
      ctx.globalAlpha = hov == null || isHov ? 1 : 0.45;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = gapColor;
      ctx.lineWidth = 1;
      ctx.stroke();
      if (isSel) {
        ctx.strokeStyle = dark ? "#fff" : "#000";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
    // Hub: the focus total (click to go back up).
    ctx.beginPath();
    ctx.arc(geom.cx, geom.cy, geom.r0 - 2, 0, Math.PI * 2);
    ctx.fillStyle = dark ? "#2a2a2a" : "#f4f4f4";
    ctx.fill();
    ctx.strokeStyle = dark ? "#555" : "#c8c8c8";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = dark ? "#eee" : "#222";
    ctx.textAlign = "center";
    ctx.font = "14px 'VT323', monospace";
    const name = focus.name || focus.path;
    ctx.fillText(name.length > 18 ? name.slice(0, 17) + "…" : name, geom.cx, geom.cy - 3);
    ctx.font = "13px 'VT323', monospace";
    ctx.fillText(formatBytes(focus.size), geom.cx, geom.cy + 12);
  });

  function chartHit(x: number, y: number): SunburstArc | "hub" | null {
    if (!chartSize.w) return null;
    // Offset/ClickInfo coords are CSS px — same space as sunburstGeom.
    const geom = sunburstGeom(chartSize.w, chartSize.h, MAX_DEPTH);
    return arcAtPoint(arcs.get(), geom, x, y);
  }
  chart.on("pointermove", (e) => {
    const me = e as unknown as { offsetX: number; offsetY: number };
    const hit = chartHit(me.offsetX, me.offsetY);
    if (hit === "hub" || hit == null) {
      hovered.set(null);
      hoverText.set(hit === "hub" ? "Click to focus the parent folder" : null);
      return;
    }
    hovered.set(hit.node.path);
    const focus = focusNode.get();
    const pct = focus && focus.size > 0 ? Math.round((hit.node.size / focus.size) * 100) : 0;
    hoverText.set(`${hit.node.path} — ${formatBytes(hit.node.size)} (${pct}%)`);
  });
  chart.on("pointerleave", () => {
    hovered.set(null);
    hoverText.set(null);
  });
  chart.onClick((e) => {
    const hit = chartHit(e.x - e.left, e.y - e.top);
    if (hit === "hub") {
      // Go up: select the focus node's parent (or clear at the scan root).
      const root = rootNode.get();
      const focus = focusNode.get();
      if (!root || !focus || focus.path === root.path) return;
      const parents = ancestorPaths(focus.path, root.path);
      const parent = parents[parents.length - 1] ?? root.path;
      selected.set(parent === root.path ? null : parent);
      table.refresh();
    } else if (hit) {
      selectFromChart(hit.node);
      table.refresh();
    }
  });

  const chartPane = new Box().flexCol().minW(0).minH(0).p(4).child(chart);

  const split = new SplitView(tablePane, chartPane, {
    persistKey: "usage.split.w",
    defaultPx: 460,
    min: 240,
    max: 760,
  })
    .grow()
    .minH(0);

  // ── statusbar ──
  const status = new StatusBar().child(
    new Label()
      .cls("cb-selectable")
      .nowrap()
      .ellipsis()
      .bindText(
        computed(() => {
          if (scanning.get()) return `Scanning… ${scannedFolders.get()} folders`;
          const hov = hoverText.get();
          if (hov) return hov;
          const root = rootNode.get();
          if (!root) return "Ready";
          const sel = selected.get();
          const node = sel ? findNode(root, sel) : null;
          if (node) {
            return `${node.path} — ${formatBytes(node.size)}${node.isFolder ? ` · ${node.items} items` : ""}`;
          }
          return `${root.name}: ${formatBytes(root.size)} · ${root.items} items`;
        }),
      ),
  );

  const win = new Window(cx.chrome)
    .fill()
    .bg(bgWindow())
    .color(fg())
    .child(toolbar)
    .child(split)
    .child(status);

  return { root: win, rescan };
}

export function buildUsageView(chrome: WindowChrome): UsageView {
  const { rescan, dispose } = mountView(chrome, usageView);
  return { rescan, dispose };
}
