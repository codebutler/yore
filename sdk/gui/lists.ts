// lists.ts — the toolkit's Lists widgets, a Wren module of their own
// ("gui/lists") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * Lists, pickers and trees: `ListBox`, `ComboBox`, `Select`, `SelectList`, `Sidebar`, `FileList`… — the Toolbox's Lists group.
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them.
 *
 * @example
 * ```wren
 * import "gui/lists" for ListBox
 * var names = ListBox.new(["Ada", "Grace"])
 * ```
 *
 * @example
 * ```ts
 * import { ListBox } from "../../sdk/gui/toolkit.ts";
 * const names = new ListBox(["Ada", "Grace"]);
 * ```
 *
 * @wren-service
 */
export {
  DataTable,
  type DataTableBackgroundContextMenuInfo,
  type DataTableCell,
  type DataTableColumn,
  type DataTableRow,
  type DataTableRowClick,
  type DataTableRowContext,
} from "./internal/widgets/data-table.ts";
export { FileTile, type FileTileBadges, type FileTileSync } from "./internal/widgets/file-tile.ts";
export { ComboBox } from "./internal/widgets/combo-box.ts";
export { FileList } from "./internal/widgets/file-list.ts";
export { FolderList } from "./internal/widgets/folder-list.ts";
export { ListBox } from "./internal/widgets/list-box.ts";
export {
  IconGrid,
  type IconGridKeyInput,
  type IconGridPoint,
  type IconGridTileContext,
  type IconGridTileOptions,
} from "./internal/widgets/icon-grid.ts";
export { IconGridLabel } from "./internal/widgets/icon-grid-label.ts";
export { SelectList, type SelectListItem } from "./internal/widgets/select-list.ts";
export { Select } from "./internal/widgets/select.ts";
export {
  Tree,
  treeBranchIds,
  type TreeContext,
  type TreeKey,
  type TreeNode,
  type TreeNodeToggle,
  type TreeNodeGlyph,
  type TreeReorder,
  type TreeSelection,
  type TreeSortOptions,
} from "./internal/widgets/tree.ts";
export { ListRow, type ListRowOptions } from "./internal/widgets/list-row.ts";
export { Repeater, type RepeaterDirection } from "./internal/widgets/repeater.ts";
export {
  VirtualList,
  type IndexRange,
  type VirtualListOptions,
  type VirtualListRowRequest,
} from "./internal/widgets/virtual-list.ts";
export {
  Sidebar,
  type SidebarGroup,
  type SidebarItemContext,
  type SidebarItemSpec,
} from "./internal/widgets/sidebar.ts";
