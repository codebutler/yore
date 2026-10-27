// tools.ts — the toolkit's authoring tools, a Wren module of their own
// ("gui/tools") so a program that does not use them does not compile them.
// TypeScript imports them from toolkit.ts, which re-exports this file.

/**
 * The widgets an editor or designer is built from: `PropertyGrid`, `ToolPalette`, `DockLayout`, `Artboard`, `WindowFramePreview`…
 *
 * They are widgets like any other (`gui/toolkit`'s `Widget` is their base);
 * this module only groups them. Each sits in its Toolbox group (Lists,
 * Bars, Layout).
 *
 * @example
 * ```wren
 * import "gui/tools" for PropertyGrid
 * var grid = PropertyGrid.new()
 * grid.sections([{"id": "text", "specs": [{"key": "caption", "label": "Caption", "kind": "text"}]}])
 * grid.values({"caption": "OK"})
 * ```
 *
 * @example
 * ```ts
 * import { PropertyGrid } from "../../sdk/gui/toolkit.ts";
 * let caption = "OK";
 * const grid = new PropertyGrid()
 *   .sections([{ id: "text", specs: [{ key: "caption", label: "Caption", kind: "text" }] }])
 *   .values({ caption })
 *   .onEdit((edit) => {
 *     if (edit.phase === "commit") caption = String(edit.value);
 *   });
 * ```
 *
 * @wren-service
 */
export {
  PropertyGrid,
  type BooleanPropertySpec,
  type ColorPropertySpec,
  type DockLayoutPropertySpec,
  type EnumPropertySpec,
  type FontPropertySpec,
  type ListPropertySpec,
  type MultilinePropertySpec,
  type PathPropertySpec,
  type NumberPropertySpec,
  type PropertyEdit,
  type PropertyBinding,
  type PropertyFormulaRequest,
  type PropertyPathRequest,
  type PropertyValueRequest,
  type PropertySection,
  type PropertySpec,
  type PropertyValue,
  type PropertyValues,
  type ReadonlyPropertySpec,
  type PropertyOption,
  type SegmentedPropertySpec,
  type SizePropertySpec,
  type TextPropertySpec,
} from "./internal/widgets/property-grid.ts";
export {
  ToolPalette,
  type ToolPaletteGroup,
  type ToolPaletteGroupPick,
  type ToolPaletteItem,
  type ToolPaletteItemKind,
  type ToolPaletteOptions,
  type ToolPaletteView,
  type ToolPaletteViews,
} from "./internal/widgets/tool-palette.ts";
export {
  Artboard,
  type ArtboardEdge,
  type ArtboardInsets,
  type ArtboardResize,
  type ArtboardResizeOptions,
  type ArtboardSize,
} from "./internal/widgets/artboard.ts";
export {
  WindowFramePreview,
  windowFrameFlags,
  windowFrameInsets,
  type WindowFrameBorder,
  type WindowFrameClientSize,
  type WindowFrameFlags,
  type WindowFrameInsets,
  type WindowFrameLook,
  type WindowFrameStyle,
  type WindowFrameToolbar,
  type WindowFrameToolbarEntry,
  type WindowFrameToolbarEntryKind,
} from "./internal/widgets/window-frame-preview.ts";
export {
  DOCK_DEFAULT_MODE,
  DockLayout,
  type DockLayoutOptions,
  type DockPanelSpec,
} from "./internal/widgets/dock-layout.ts";
export {
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  floatPanel,
  pinPanel,
  type DockAnchor,
  type DockAutoHide,
  type DockAxis,
  type DockCenter,
  type DockFloating,
  type DockFloatRect,
  type DockLayoutValue,
  type DockSide,
  type DockSplit,
  type DockTabs,
  type DockTree,
} from "./internal/dock-layout-model.ts";
export { DesignSurface } from "./internal/widgets/design-surface.ts";
export { DocumentTabs, type DocumentTab } from "./internal/widgets/document-tabs.ts";
export {
  DocumentLayout,
  type DocumentAdoptRequest,
  type DocumentLayoutGroup,
  type DocumentLayoutOptions,
  type DocumentPlacement,
  type DocumentTabMenuRequest,
  type DocumentTearOffRequest,
  type DocumentTearOffRestore,
  type DocumentWindowRect,
} from "./internal/widgets/document-layout.ts";
export type { DocumentLayoutTab } from "./internal/widgets/document-tab-row.ts";
export type {
  DocDirection,
  DocGroup,
  DocSide,
  DocSplit,
  DocTree,
  DocumentLayoutValue,
} from "./internal/document-layout-model.ts";
export type {
  DesignItem,
  DesignSize,
  DesignRect,
  DesignTool,
  DesignChange,
  DesignHandle,
  DesignConnect,
  DesignContextMenu,
  DesignHandleDoubleClick,
} from "./internal/widgets/design-surface.ts";
