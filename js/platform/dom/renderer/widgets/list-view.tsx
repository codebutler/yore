// ListView — virtualized list/grid (spec §Widget catalog; Phase-2 plan Task 9;
// spec §Lessons #3: virtualization is a primitive, replacing v1's
// document.createElement loops). HOST REALM (pc-ui-dom): it owns a scrolling
// container + a scrollTop/viewport signal, so it needs the realized node + a
// scroll listener. Renders ONLY the visible window of items (computeListWindow /
// computeGridWindow) into the scroller; a signal-driven accessor child re-windows
// reactively on scroll, viewport resize, OR an items change.
//
// items may be a plain array OR an accessor `() => T[]` (for live data —
// FolderView passes a vfs-backed accessor so the list re-windows when entries
// change). renderItem(item, index) returns the cell widget (e.g. a ListTile).
//
// DEFERRED (noted): `tail` (auto-pin to bottom on append — shouldPinTail is
// ready in list-window.ts) and `reorderable` + onReorder (pointer DnD).
import { createSignal } from "solid";
import { Box } from "/js/ui/primitives.ts";
import { computeListWindow, computeGridWindow, computeGridColumns, computeGridSpans } from "/js/shared/virtualization/list-window.ts";
import { listRowStyle, GRID_BACKGROUND, LIST_HEADER_STYLE, GRID_PADDING, GRID_GAP } from "/js/ui/recipes/list-view.ts";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "/js/ui/types.ts";

// Resolve the inline size actually available to the grid scroller. The scroller
// carries `width: 100%`, but that collapses when an ancestor shrink-wraps it (a
// centering flex host cell with no definite main size). Climb to the offset
// parent — the nearest positioned ancestor, which the host cell establishes
// (position: relative) — summing the horizontal padding+border of every element
// crossed on the way (including the offset parent's own padding, which its
// clientWidth still counts). The remainder is the content box the grid auto-fill
// should size against. Falls back to the scroller's clientWidth if there is no
// offset parent (detached / unpositioned context) or the result is degenerate.
function availableInlineWidth(el: HTMLElement): number {
  // offsetParent is Element | null per the DOM spec, but clientWidth / parentElement
  // are only on HTMLElement; guard with instanceof so we narrow without a cast.
  const host = el.offsetParent;
  if (!(host instanceof HTMLElement)) return el.clientWidth;
  let inset = 0;
  for (let node: HTMLElement | null = el; node && node !== host; node = node.parentElement) {
    const cs = getComputedStyle(node);
    inset +=
      parseFloat(cs.paddingLeft) +
      parseFloat(cs.paddingRight) +
      parseFloat(cs.borderLeftWidth) +
      parseFloat(cs.borderRightWidth);
  }
  const hostCs = getComputedStyle(host);
  inset += parseFloat(hostCs.paddingLeft) + parseFloat(hostCs.paddingRight);
  const avail = host.clientWidth - inset;
  return avail > 0 ? avail : el.clientWidth;
}

export interface ListViewProps<T> {
  items: T[] | (() => T[]);
  layout?: "list" | "grid";
  // list: row height (px). grid: cell box.
  itemHeight?: number;
  cellWidth?: number;
  cellHeight?: number;
  renderItem: (item: T, index: number) => WidgetTree;
  // list only — when an item is selected the ROW gets v1's full-row accent wash
  // (cb-table `tbody tr.is-selected`, 0.22), matching how v1 list mode paints
  // selection on the <tr> rather than the cell. Omit and rows stripe normally.
  isSelected?: (item: T, index: number) => boolean;
  // list only — a single-column header label (v1's cb-table "Name" thead). When
  // set, a static header strip (LIST_HEADER_STYLE) renders above the scroller and
  // the container becomes a flex column wrapping header + scroller. Omit and the
  // list is headerless (a bare scrolling column).
  header?: string;
  overscan?: number;
  // grid only — inter-cell gap + container padding (default v1's 8px / 10px,
  // from .cb-folder-view-grid). The graph-paper background is on by default in
  // grid mode (set `false` to suppress for non-folder grids).
  gap?: number;
  padding?: number;
  gridBackground?: boolean;
  style?: StyleObject;
}

export function ListView<T>(props: ListViewProps<T>): ElementSpec {
  const layout = props.layout ?? "list";
  const itemHeight = props.itemHeight ?? 28;
  const cellW = props.cellWidth ?? 80;
  const cellH = props.cellHeight ?? 80;
  const gap = props.gap ?? GRID_GAP;
  const pad = props.padding ?? GRID_PADDING;
  const gridBg = props.gridBackground ?? true;
  const getItems = (): T[] =>
    typeof props.items === "function" ? props.items() : props.items;

  // Scroll + viewport are host-realm signals; the accessor child reads them so a
  // change re-windows just this binding (the renderer's reactive insert slot).
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportH, setViewportH] = createSignal(0);
  const [containerW, setContainerW] = createSignal(0);

  const content = (): WidgetTree => {
    const items = getItems();
    if (layout === "grid") {
      // Lay the window out through a native auto-fill CSS grid (v1's
      // `.cb-folder-view-grid`): the grid derives its own column count from its
      // width, so it renders correctly without a settled host measurement and
      // without collapsing inside an indefinite-width flex parent. The windowing
      // math still slices which rows are live (so a 2000-tile grid stays cheap);
      // off-window rows are reserved by full-row spacers above/below the live
      // cells (gridColumn: 1 / -1) so the scrollable height is accurate.
      //
      // Column count for the windowing slice tracks the grid's own auto-fill
      // rule — `floor((innerW + gap) / (cellW + gap))` — so the row math agrees
      // with what the browser lays out; before the host width is measured we
      // window against the full list (columns ≈ 1), which over-renders harmlessly
      // until the ResizeObserver supplies the real width.
      const pitchH = cellH + gap;
      const innerW = Math.max(0, containerW() - pad * 2);
      const columns = computeGridColumns(innerW, cellW, gap);
      const w = computeGridWindow({
        scrollTop: Math.max(0, scrollTop() - pad),
        viewportHeight: viewportH(),
        cellWidth: cellW + gap,
        cellHeight: pitchH,
        containerWidth: innerW,
        count: items.length,
        overscan: props.overscan,
      });
      const { rowsBefore, rowsAfter } = computeGridSpans(w.startIndex, w.endIndex, items.length, columns);
      const cells: WidgetTree[] = [];
      // Leading spacer: reserves the un-rendered rows above the window so the
      // live cells sit at their true scroll offset (height = rows × pitch − the
      // trailing gap the grid would not draw above the first live row).
      if (rowsBefore > 0) {
        cells.push(
          <Box style={{ gridColumn: "1 / -1", height: `${rowsBefore * pitchH}px` }} />,
        );
      }
      for (let i = w.startIndex; i < w.endIndex; i++) {
        // Place the cell directly as a grid item (no width-clamping wrapper) so
        // the track sizes to the tile's natural width — v1's `.cb-folder-view-tile`
        // is a fixed 80px, which the `minmax(cellW, max-content)` track honors.
        cells.push(props.renderItem(items[i], i));
      }
      // Trailing spacer: reserves the rows below the window. −gap trims the
      // extra gap the grid would add after the last spanned row.
      if (rowsAfter > 0) {
        cells.push(
          <Box style={{ gridColumn: "1 / -1", height: `${Math.max(0, rowsAfter * pitchH - gap)}px` }} />,
        );
      }
      return (
        <Box
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${cellW}px, max-content))`,
            gap: `${gap}px`,
            padding: `${pad}px`,
            alignContent: "start",
            justifyContent: "start",
          }}
        >
          {cells}
        </Box>
      );
    }
    const w = computeListWindow({
      scrollTop: scrollTop(),
      viewportHeight: viewportH(),
      itemHeight,
      count: items.length,
      overscan: props.overscan,
    });
    const rows: WidgetTree[] = [];
    for (let i = w.startIndex; i < w.endIndex; i++) {
      const sel = props.isSelected ? props.isSelected(items[i], i) : false;
      rows.push(
        <Box
          style={{
            position: "absolute",
            top: `${i * itemHeight}px`,
            left: "0",
            right: "0",
            height: `${itemHeight}px`,
            boxSizing: "border-box",
            display: "flex",
            alignItems: "center",
            // v1's list rows render through a cb-table whose `td` carries
            // `padding: 4px 10px` (css/cb-table.css) — the row's *cell* owns the
            // horizontal inset, so the name glyph starts 10px in. The ROW (this
            // td-equivalent) supplies that 10px here so the rendered cell content
            // sits at v1's offset; vertical padding is unneeded since the row is a
            // fixed `itemHeight` flex box that centers its content. Consumers
            // render the bare ListTile cell (no per-tile horizontal pad) and
            // inherit this inset, matching v1's box model.
            paddingLeft: "10px",
            paddingRight: "10px",
            ...listRowStyle(i, sel),
          }}
        >
          {props.renderItem(items[i], i)}
        </Box>,
      );
    }
    return <Box style={{ position: "relative", height: `${w.totalHeight}px` }}>{rows}</Box>;
  };

  // A list-mode header band turns the widget into a flex column (header strip +
  // scroller) so the header stays put while the body scrolls — v1's sticky
  // cb-table thead. props.style (border/width/height) rides the OUTER wrapper in
  // that case so the frame encloses both; the scroller just fills the rest. With
  // no header the scroller IS the container and carries props.style directly.
  const hasHeader = layout === "list" && props.header != null;

  const scroller = (
    <Box
      scrollbar="default"
      style={{
        overflow: "auto",
        position: "relative",
        // The header'd layout makes the scroller flex-fill the column below the
        // strip; otherwise it's the outer frame and takes props.style's box.
        ...(hasHeader ? { flex: "1 1 auto", minHeight: 0 } : {}),
        // Grid mode fills its parent like v1's `.cb-folder-view-grid` (flex: 1 1
        // auto): grow + shrink to the available box and never let the auto-fill
        // grid push the scroller below the cell. props.style wins last.
        ...(layout === "grid" ? { flex: "1 1 auto", minWidth: 0, minHeight: 0 } : {}),
        // Grid mode paints v1's faint 10px graph-paper background on the scroller
        // (FolderView puts it on its native grid; here it rides the container so it
        // tiles under the grid cells). props.style wins last.
        ...(layout === "grid" && gridBg ? GRID_BACKGROUND : {}),
        ...(hasHeader ? {} : (props.style ?? {})),
      }}
    >
      {content}
    </Box>
  );

  // Host wiring: track scrollTop + measure the viewport. clientHeight/clientWidth
  // are 0 until the node is attached + laid out, so a ResizeObserver supplies the
  // real size post-attach (which re-windows via the signal). Always observe the
  // SCROLLER — its clientHeight is the windowing viewport, not the
  // header-inclusive wrapper.
  setMountHook(scroller, (el: HTMLElement) => {
    const measure = (): void => {
      setViewportH(el.clientHeight);
      // Grid mode needs the AVAILABLE inline size to choose the auto-fill column
      // count — but the scroller's own clientWidth collapses to ~0 when an
      // ancestor shrink-wraps it (a `width: 100%` chain through a flex item with
      // no definite main size, e.g. a centering host cell). Resolve the real
      // available width from the nearest definite-width ancestor (the offset
      // parent / containing block) minus the horizontal insets crossed to reach
      // it. v1's grid sidesteps this because it is itself the `flex: 1 1 auto`
      // child of that container; ListView reconstructs the same available width.
      setContainerW(layout === "grid" ? availableInlineWidth(el) : el.clientWidth);
    };
    measure();
    el.addEventListener("scroll", () => setScrollTop(el.scrollTop), { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
    }
  });

  if (!hasHeader) return scroller;
  return (
    <Box
      style={{
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        overflow: "hidden",
        ...props.style,
      }}
    >
      <Box style={LIST_HEADER_STYLE}>{props.header}</Box>
      {scroller}
    </Box>
  );
}
