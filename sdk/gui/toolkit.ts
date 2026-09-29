// toolkit.ts — a GPUI-style typed fluent widget toolkit.
//
// There is ZERO CSS — in the toolkit, apps, or a stylesheet. Styling is typed
// fluent methods (`.bg(accentColor(.12))`, `.padX(12)`, `.rounded()`), GPUI-style.
// Pseudo-states (hover / press / focus / selected) are style refinements
// composed in TypeScript and resolved by the renderer.
// Reactivity is the TC39-shaped signal seam (sdk/std/signal.ts), re-exported so apps
// import only the toolkit. Model: Solid-style fine-grained + persistent tree.
//
// Widgets own a semantic tree, never a native element. The renderer owns DOM
// mechanics, and the semantic Window owns typed title, key, and frame commands.

/**
 * The toolkit's widgets: build a window's content from the same fluent
 * classes a TypeScript app uses.
 *
 * Every widget is a class (`Button`, `Column`, `Label`…) made with `new`;
 * its setters return the widget, so a tree reads as one chain, and
 * `children([…])` puts other widgets inside it. Events are blocks:
 * `button.onClick { |e| … }`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Button, Label
 * var ok = Button.new("OK")
 * System.print(ok.text) //> OK
 * ```
 *
 * @example
 * ```ts
 * import { Button, Column, Label, computed, signal } from "../../sdk/gui/toolkit.ts";
 * const clicks = signal(0);
 * window.child(
 *   new Column().gap(8).children([
 *     new Button("Click me").onClick(() => clicks.set(clicks.get() + 1)),
 *     new Label().bindText(computed(() => `${clicks.get()} clicks`)),
 *   ]),
 * );
 * ```
 *
 * @wren-service
 */
export { signal, computed, effect, untrack } from "../std/signal.ts";
export type { Signal, ReadSignal } from "../std/signal.ts";
export { prefersDark } from "./color-scheme.ts";
export { prefersReducedMotion } from "./internal/motion-preference.ts";
export {
  RichTextEditor,
  type RichTextContextMenuRequest,
} from "./internal/widgets/rich-text-editor.ts";
export {
  Console,
  type ConsoleEntry,
  type ConsoleEntryKind,
  type ConsoleSubmission,
  type ConsoleOptions,
} from "./internal/widgets/console.ts";
export { CodeEditor } from "./internal/widgets/code-editor.ts";
export { Sheet } from "./internal/widgets/sheet.ts";
export { Slide } from "./internal/widgets/slide.ts";
export { WebView, type WebViewMessage } from "./internal/widgets/web-view.ts";
export { EngineSurface } from "./internal/widgets/engine-surface.ts";
export { AssistantCharacter } from "./internal/widgets/assistant-character.ts";
export { FieldGroup } from "./internal/widgets/field-group.ts";
export { Grid } from "./internal/widgets/grid.ts";
export { Heading } from "./internal/widgets/heading.ts";
export { Fieldset } from "./internal/widgets/fieldset.ts";
export { Legend } from "./internal/widgets/legend.ts";
export { LabeledToolButton } from "./internal/widgets/labeled-tool-button.ts";
export { Throbber } from "./internal/widgets/throbber.ts";
export { AudioPlayer } from "./internal/widgets/audio-player.ts";
export { VideoPlayer } from "./internal/widgets/video-player.ts";
export { CameraSource } from "./internal/widgets/camera-source.ts";
export { Wasm4Console } from "./internal/widgets/wasm4-console.ts";
export { FlashConsole, type FlashConsoleState } from "./internal/widgets/flash-console.ts";
export { PdfPages, PDF_THUMB_WIDTH } from "./internal/widgets/pdf-pages.ts";
export { PdfThumbnails } from "./internal/widgets/pdf-thumbnails.ts";
export {
  TerminalSurface,
  type TerminalKey,
  type TerminalMark,
  type TerminalNotification,
  type TerminalSurfaceOptions,
  type TerminalSurfaceSize,
  type TerminalViewport,
} from "./internal/widgets/terminal-surface.ts";
export { Article } from "./internal/widgets/article.ts";
export { StatusToggle } from "./internal/widgets/status-toggle.ts";
export { StatTile } from "./internal/widgets/stat-tile.ts";
export { Radio } from "./internal/widgets/radio.ts";
export {
  NavGroup,
  type NavGroupButton,
  type NavGroupOptions,
} from "./internal/widgets/nav-group.ts";
export { Notice } from "./internal/widgets/notice.ts";
export { Badge } from "./internal/widgets/badge.ts";
export { Dot } from "./internal/widgets/dot.ts";
export { InlineCode } from "./internal/widgets/inline-code.ts";
export { Progress } from "./internal/widgets/progress.ts";
export { Slider } from "./internal/widgets/slider.ts";
export { ToolbarSeparator } from "./internal/widgets/toolbar-separator.ts";
export { EmptyState, type EmptyStateVariant } from "./internal/widgets/empty-state.ts";
export { ShareStatus, type ShareStatusInfo } from "./internal/widgets/share-status.ts";
export {
  Segmented,
  type SegmentedOption,
  type SegmentedOptions as SegmentedOpts,
} from "./internal/widgets/segmented.ts";
export { bindKeyed } from "./internal/bind-keyed.ts";
export { bindWidget } from "./internal/bind-widget.ts";
export { each } from "./each.ts";
export { Widget } from "./internal/widgets/widget.ts";
export { Sizing, effectiveMode } from "./sizing.ts";
export type { AxisSizing, AxisBounds, SizingMode, WidgetSizing } from "./sizing.ts";
export { Surface, type SurfaceOptions } from "./internal/widgets/surface.ts";
export { Overlay, type OverlayOptions } from "./internal/widgets/overlay.ts";
export { DesktopIconLabel } from "./internal/widgets/desktop-icon-label.ts";
export { SelectionMarquee } from "./internal/widgets/selection-marquee.ts";
export { PreviewStamp } from "./internal/widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./internal/widgets/screensaver-backdrop.ts";
export { Box } from "./internal/widgets/box.ts";
export { Column } from "./internal/widgets/column.ts";
export { Row } from "./internal/widgets/row.ts";
export { Button } from "./internal/widgets/button.ts";
export {
  Canvas,
  type CanvasPaintEvent,
  type CanvasPointer,
  type CanvasSize,
  type CanvasUpdateEvent,
} from "./internal/widgets/canvas.ts";
export { VectorCanvas } from "./internal/widgets/vector-canvas.ts";
export { Checkbox } from "./internal/widgets/checkbox.ts";
export { CheckControl } from "./internal/widgets/check-control.ts";
export { TextControl, type TextControlKeySample } from "./internal/widgets/text-control.ts";
export { CodeBlock } from "./internal/widgets/code-block.ts";
export { PrintHost } from "./internal/widgets/print-host.ts";
export {
  DataTable,
  type DataTableBackgroundContextMenuInfo,
  type DataTableCell,
  type DataTableColumn,
  type DataTableRow,
  type DataTableRowClick,
  type DataTableRowContext,
} from "./internal/widgets/data-table.ts";
export { FieldLabel } from "./internal/widgets/field-label.ts";
export { FormRow, type FormRowOptions } from "./internal/widgets/form-row.ts";
export {
  Glyph,
  type GlyphComposite,
  type GlyphIcon,
  type GlyphMetrics,
  type GlyphOptions,
  type GlyphSpec,
} from "./internal/widgets/glyph.ts";
export { FileTile, type FileTileBadges, type FileTileSync } from "./internal/widgets/file-tile.ts";
export { Icon } from "./internal/widgets/icon.ts";
export { Image } from "./internal/widgets/image.ts";
export { ComboBox } from "./internal/widgets/combo-box.ts";
export { FileList } from "./internal/widgets/file-list.ts";
export { FolderList } from "./internal/widgets/folder-list.ts";
export { GroupBox } from "./internal/widgets/group-box.ts";
export { ListBox } from "./internal/widgets/list-box.ts";
export { PictureBox } from "./internal/widgets/picture-box.ts";
export { Line, type LineDirection } from "./internal/widgets/line.ts";
export { Shape, type ShapeFigure } from "./internal/widgets/shape.ts";
export { Img } from "./internal/widgets/img.ts";
export {
  IconGrid,
  type IconGridKeyInput,
  type IconGridPoint,
  type IconGridTileContext,
  type IconGridTileOptions,
} from "./internal/widgets/icon-grid.ts";
export { IconGridLabel } from "./internal/widgets/icon-grid-label.ts";
export { Link, type LinkOptions } from "./internal/widgets/link.ts";
export { LcdDevice, type LcdDeviceAction } from "./internal/widgets/lcd-device.ts";
export {
  ListDetail,
  type ListDetailOptions,
  type ListDetailOpts,
} from "./internal/widgets/list-detail.ts";
export { MediaPlayer } from "./internal/widgets/media-player.ts";
export { Panel } from "./internal/widgets/panel.ts";
export { Style } from "./internal/style.ts";
export { ColorPicker } from "./internal/widgets/color-picker.ts";
export { Color, type ColorMode, type ColorToken } from "../std/color.ts";
export {
  ColorPickerPanel,
  COLOR_PICKER_PALETTE,
  COLOR_PICKER_THEME_TOKENS,
  COLOR_PICKER_TRIGGER,
  recentColors,
  resolveColorHex,
  type ColorChange,
  type ColorPickerPanelOptions,
  type ColorPickerPhase,
  type ColorPickerThemeEntry,
} from "./internal/widgets/color-picker-panel.ts";
export {
  PropertyGrid,
  type BooleanPropertySpec,
  type ColorPropertySpec,
  type EnumPropertySpec,
  type FontPropertySpec,
  type ListPropertySpec,
  type MultilinePropertySpec,
  type PathPropertySpec,
  type NumberPropertySpec,
  type PropertyEdit,
  type PropertySection,
  type PropertySpec,
  type PropertyValue,
  type PropertyValues,
  type ReadonlyPropertySpec,
  type TextPropertySpec,
} from "./internal/widgets/property-grid.ts";
export {
  DEFAULT_PROPERTY_FONT,
  describePropertyFont,
  describePropertyList,
  formatPropertyFont,
  parsePropertyFont,
  type PropertyFont,
} from "./property-font.ts";
export {
  ToolPalette,
  type ToolPaletteAction,
  type ToolPaletteGroup,
  type ToolPaletteItem,
  type ToolPaletteOptions,
  type ToolPaletteTool,
  type ToolPaletteToggle,
} from "./internal/widgets/tool-palette.ts";
export {
  EMPTY_HISTORY_SAVED,
  HISTORY_BASE_LABEL,
  HistoryPanel,
  type HistoryPanelOptions,
  type HistoryPanelSaved,
  type HistoryPanelSession,
  type HistoryPanelVersion,
} from "./internal/widgets/history-panel.ts";
export {
  EMPTY_HISTORY_TIMELINE,
  UNLABELED_HISTORY_STEP,
  historyLabelParts,
  type HistoryLabel,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "./internal/history-timeline.ts";
export { Paragraph as Para, Paragraph } from "./internal/widgets/paragraph.ts";
export { SearchField } from "./internal/widgets/search-field.ts";
export { SectionHeader } from "./internal/widgets/section-header.ts";
export { SelectList, type SelectListItem } from "./internal/widgets/select-list.ts";
export { Select } from "./internal/widgets/select.ts";
export type { SelectEntry, SelectHeader, SelectOption } from "./internal/widgets/select-types.ts";
export { Spacer } from "./internal/widgets/spacer.ts";
export { TabbedPane } from "./internal/widgets/tabbed-pane.ts";
export { Table } from "./internal/widgets/table.ts";
export { TableBody } from "./internal/widgets/table-body.ts";
export { TableCell } from "./internal/widgets/table-cell.ts";
export { TableHead } from "./internal/widgets/table-head.ts";
export { TableHeaderCell } from "./internal/widgets/table-header-cell.ts";
export { TableRow } from "./internal/widgets/table-row.ts";
export { Tabs } from "./internal/widgets/tabs.ts";
export { DocumentTabs, type DocumentTab } from "./internal/widgets/document-tabs.ts";
export { TextArea } from "./internal/widgets/text-area.ts";
export { ToolButton } from "./internal/widgets/tool-button.ts";
export {
  Tree,
  treeBranchIds,
  type TreeContext,
  type TreeKey,
  type TreeNode,
  type TreeNodeToggle,
  type TreeReorder,
  type TreeSelection,
  type TreeSortOptions,
} from "./internal/widgets/tree.ts";
export { ViewToggle, type ViewToggleOption } from "./internal/widgets/view-toggle.ts";
export { Window, type PageSetup, type WindowOptions } from "./internal/widgets/window.ts";
export { Menu } from "./internal/menu-tree.ts";
export type {
  DragEndSample,
  DragOverSample,
  DragStartSample,
  DropSample,
} from "./internal/drag-drop.ts";
export type { DropFilter, DragState } from "./internal/drag-rules.ts";
export { Label } from "./internal/widgets/label.ts";
export {
  Run,
  run,
  icon,
  markdown,
  plainText,
  type RunFont,
  type StyledContent,
} from "./styled-text.ts";
export {
  markdownDocument,
  styledDocument,
  documentText,
  type Block,
  type ListItem,
  type ColumnAlign,
  type BlockSpacing,
  type StyledDocument,
} from "./styled-document.ts";
export {
  MarkdownView,
  DOCUMENT_LOOK,
  type DocumentLook,
  type DocumentResource,
} from "./internal/widgets/markdown-view.ts";
export { Span } from "./internal/widgets/span.ts";
export { GhostButton } from "./internal/widgets/ghost-button.ts";
export { Input } from "./internal/widgets/input.ts";
export {
  Listbox,
  openListbox,
  type ListboxAnchor,
  type ListboxDismissPoint,
  type ListboxHandle,
  type ListboxOptions,
} from "./internal/widgets/listbox.ts";
export {
  openQuickOpen,
  type QuickOpenItem,
  type QuickOpenMode,
  type QuickOpenOptions,
} from "./internal/widgets/quick-open.ts";
export { fuzzyFilter, fuzzyMatch, type FuzzyMatch } from "../std/fuzzy.ts";
export {
  Popover,
  openPopover,
  type PopoverHandle,
  type PopoverOptions,
} from "./internal/widgets/popover.ts";
export {
  EDGE_MARGIN,
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type Viewport,
  type ZBand,
} from "./internal/floating-layer.ts";
export { Toolbar } from "./internal/widgets/toolbar.ts";
export { MenuButton } from "./internal/widgets/menu-button.ts";
export { IconButton } from "./internal/widgets/icon-button.ts";
export { StatusBar } from "./internal/widgets/status-bar.ts";
export { ListRow, type ListRowOptions } from "./internal/widgets/list-row.ts";
export {
  SplitView,
  type SplitViewOptions,
  type SplitViewOpts,
} from "./internal/widgets/split-view.ts";
export {
  DOCK_DEFAULT_MODE,
  DockLayout,
  type DockFloatHost,
  type DockFloatRequest,
  type DockLayoutOptions,
  type DockPanelSpec,
} from "./internal/widgets/dock-layout.ts";
export {
  DockPanelFrame,
  type DockPanelFrameItem,
  type DockPanelGrip,
} from "./internal/widgets/dock-panel-frame.ts";
export {
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  floatPanel,
  pinPanel,
  type DockFloatRect,
  type DockLayoutValue,
  type DockSide,
  type DockTree,
} from "./internal/dock-layout-model.ts";
export {
  VirtualList,
  type VirtualListOptions,
  type VirtualListRowRequest,
} from "./internal/widgets/virtual-list.ts";
export { Bold } from "./internal/widgets/bold.ts";
export {
  Sidebar,
  type SidebarGroup,
  type SidebarItemContext,
  type SidebarItemSpec,
} from "./internal/widgets/sidebar.ts";
export {
  autoLength,
  contentLength,
  em,
  fr,
  maxContentLength,
  percent,
  px,
  viewportHeight,
  viewportWidth,
  accentColor,
  backgroundColor,
  buttonColor,
  colorPaint,
  dangerColor,
  foregroundColor,
  hexColor,
  inputColor,
  rgbColor,
  shareColor,
  ch,
  successColor,
  transparentColor,
  warningColor,
  windowColor,
  type ContextPressSample,
  type WordSample,
  type DragSample,
  type HoverSample,
  type KeyStrokeSample,
  type KeySample,
  type MouseButtonName,
  type MouseSample,
  type PointerPressSample,
  type PressSample,
  type RightClickSample,
} from "./internal/widgets/widget.ts";
export type {
  CanvasDither,
  CanvasDitherSpec,
  CanvasFill,
  CanvasGradientStop,
  CanvasLinearGradientValue,
  CanvasRadialGradientValue,
  CanvasConicGradientValue,
  CanvasCameraSurface,
  CanvasImage,
  CanvasPixels,
  CanvasPixelEditor,
  CanvasWorkerTransfer,
  CanvasClip,
  CanvasGroup,
  CanvasEllipse,
  CanvasImagePrimitive,
  CanvasPath,
  CanvasPathCommand,
  CanvasPixelsPrimitive,
  CanvasTransform,
  CanvasShadow,
  CanvasPrimitive,
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasColor,
  VectorCanvasColorStop,
  VectorCanvasDoubleClick,
  VectorCanvasEffect,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasNode,
  VectorCanvasPointerSample,
  VectorCanvasPaint,
  VectorCanvasPathPoint,
  VectorCanvasState,
  VectorCanvasStroke,
  VectorCanvasTextEdit,
  VectorCanvasTextEditor,
  VectorCanvasTransform,
  CodeEditorCollaborationId,
  CodeEditorCompletionMember,
  CodeEditorCompletionScope,
  CodeEditorCompletionSymbol,
  CodeEditorCompletionType,
  CodeEditorDataTip,
  CodeEditorDiagnostic,
  CodeEditorFoldRange,
  CodeEditorHighlight,
  CodeEditorInlayHint,
  CodeEditorSemanticModifier,
  CodeEditorSemanticToken,
  CodeEditorSemanticType,
  CodeEditorSignature,
  CodeEditorSignatureHelp,
  CodeEditorSignatureParameter,
  CodeEditorHistory,
  CodeEditorHistoryStep,
  CodeEditorHover,
  CodeEditorLanguage,
  CodeEditorBounds,
  CodeEditorSelection,
  CodeEditorSelectionRange,
  CodeEditorTextEdit,
  DoomBootPolicy,
  DoomMode,
  DoomSurfaceController,
  EngineSurfaceController,
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  GeckoPromptReply,
  GeckoPromptRequest,
  GeckoContextMenuActions,
  GeckoContextMenuFlags,
  GeckoContextMenuInfo,
  GeckoContextMenuRequest,
  GeckoSocket,
  GeckoSurfaceController,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextFormatState,
  RichTextHtmlNode,
  RichTextLinkInfo,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextRange,
  RichTextSelection,
  SheetAction,
  SheetCell,
  SheetCellCommit,
  SheetCellValue,
  SheetClear,
  SheetDocument,
  SheetFill,
  SheetImage,
  SheetImageAction,
  SheetHistoryAction,
  SheetPosition,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
  SheetState,
  SlideAction,
  SlideBackground,
  SlideCard,
  SlideDocument,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlidePaintChange,
  SlidePaintTool,
  SlideResult,
  SlideState,
  SlideTextEdit,
  SlideTextRun,
  ExternalDropFile,
  FileDragExport,
  FileDragSource,
  FileDropTarget,
  // A canvas scene's paint values (CanvasPrimitive's colours). Everything
  // else in the toolkit takes std/color's Color; scene code lowers one with
  // colorPaint. G4's in-worker Canvas replaces these (plan § G1.6a).
  ThemeColor,
  RgbColor,
  EventModifiers,
  Length,
  Rect,
} from "../platform/renderer/types.ts";
export type { WindowFrameKeyInfo as WindowKeyInfo } from "../platform/renderer/types.ts";
export type { PrintOptions } from "../platform/renderer/types.ts";
export { applyReorder } from "./drag-reorder.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";

export {
  Artboard,
  type ArtboardEdge,
  type ArtboardInsets,
  type ArtboardResize,
  type ArtboardResizeOptions,
  type ArtboardSize,
} from "./internal/widgets/artboard.ts";
export { DesignSurface } from "./internal/widgets/design-surface.ts";
export {
  WindowFramePreview,
  windowFrameFlags,
  windowFrameInsets,
  type WindowFrameBorder,
  type WindowFrameClientSize,
  type WindowFrameFlags,
  type WindowFrameInsets,
  type WindowFrameLook,
} from "./internal/widgets/window-frame-preview.ts";
export type {
  DesignItem,
  DesignSize,
  DesignRect,
  DesignTool,
  DesignChange,
  DesignHandle,
  DesignContextMenu,
} from "./internal/widgets/design-surface.ts";
export { SlideObjectView } from "./internal/widgets/slide-object-view.ts";
export { nudge as nudgeDesignItems } from "./design-surface-geom.ts";
export { SlidePaintLayer } from "./internal/widgets/slide-paint-layer.ts";
export type {
  SlidePaintLayerState,
  SlidePaintLayerChange,
} from "./internal/widgets/slide-paint-layer.ts";
