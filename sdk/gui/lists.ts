// lists.ts — the toolkit's Lists widgets, a Wren module of their own
// ("gui/lists") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Lists, pickers and trees: `ListView`, `Select`, `Sidebar`, `FileList`… — the Toolbox's Lists group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/lists" for ListView
 * var names = ListView.new().items(["Ada", "Grace"])
 * ```
 *
 * @example
 * ```ts
 * import { ListView } from "../../sdk/gui/toolkit.ts";
 * const names = new ListView([
 *   { id: "ada", label: "Ada" },
 *   { id: "grace", label: "Grace" },
 * ]);
 * ```
 *
 * @wren-service
 */
export {
  ColumnBrowser,
  type ColumnBrowserColumn,
  type ColumnBrowserContext,
  type ColumnBrowserItem,
  type ColumnBrowserItemPress,
  type ColumnBrowserRowRequest,
} from "./internal/widgets/column-browser.ts";
export {
  DataTable,
  type DataTableBackgroundContextMenuInfo,
  type DataTableCell,
  type DataTableCellRequest,
  type DataTableColumn,
  type DataTableDesign,
  type DataTableDesignColumn,
  type DataTableDesignRow,
  type DataTableRow,
  type DataTableRowClick,
  type DataTableRowContext,
  type DataTableRowRange,
} from "./internal/widgets/data-table.ts";
export { FileTile, type FileTileBadges, type FileTileSync } from "./internal/widgets/file-tile.ts";
export { FileList } from "./internal/widgets/file-list.ts";
export { FolderList } from "./internal/widgets/folder-list.ts";
export {
  IconGrid,
  type IconGridFile,
  type IconGridFileTileOptions,
  type IconGridIconTileOptions,
  type IconGridKeyInput,
  type IconGridPoint,
  type IconGridTileContext,
  type IconGridTileOptions,
} from "./internal/widgets/icon-grid.ts";
export {
  ListView,
  AUTO_VIRTUAL_ROWS,
  type ListViewItem,
  type ListViewRowRequest,
  type ListKey,
  type ListVirtualOptions,
  type IndexRange,
} from "./internal/widgets/list-view.ts";
export { ListViewRow } from "./internal/widgets/list-view-row.ts";
export { Select } from "./internal/widgets/select.ts";
export {
  Tree,
  treeBranchIds,
  treeCheckState,
  treeCheckTargets,
  type TreeContext,
  type TreeKey,
  type TreeNode,
  type TreeNodeToggle,
  type TreeCheck,
  type TreeNodeGlyph,
  type TreeReorder,
  type TreeSelection,
  type TreeSortOptions,
} from "./internal/widgets/tree.ts";
export {
  Repeater,
  type RepeaterDirection,
  type RepeaterRowRequest,
} from "./internal/widgets/repeater.ts";
export { RepeaterRow } from "./internal/widgets/repeater-row.ts";
export { TileGrid } from "./internal/widgets/tile-grid.ts";
export {
  Sidebar,
  type SidebarGroup,
  type SidebarItemContext,
  type SidebarItemSpec,
} from "./internal/widgets/sidebar.ts";
