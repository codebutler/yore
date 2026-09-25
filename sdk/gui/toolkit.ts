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

export { signal, computed, effect, untrack } from "../std/signal.ts";
export type { Signal, ReadSignal } from "../std/signal.ts";
export { prefersDark } from "./color-scheme.ts";
export { prefersReducedMotion } from "./motion-preference.ts";
export { RichTextEditor, type RichTextContextMenuRequest } from "./widgets/rich-text-editor.ts";
export {
  Console,
  type ConsoleEntry,
  type ConsoleEntryKind,
  type ConsoleSubmission,
  type ConsoleOptions,
} from "./widgets/console.ts";
export { CodeEditor } from "./widgets/code-editor.ts";
export { Sheet } from "./widgets/sheet.ts";
export { Slide } from "./widgets/slide.ts";
export { WebView, type WebViewMessage } from "./widgets/web-view.ts";
export { EngineSurface } from "./widgets/engine-surface.ts";
export { AssistantCharacter } from "./widgets/assistant-character.ts";
export { Form } from "./widgets/form.ts";
export { Grid } from "./widgets/grid.ts";
export { Heading } from "./widgets/heading.ts";
export { Fieldset } from "./widgets/fieldset.ts";
export { Legend } from "./widgets/legend.ts";
export { LabeledToolButton } from "./widgets/labeled-tool-button.ts";
export { Throbber } from "./widgets/throbber.ts";
export { AudioPlayer } from "./widgets/audio-player.ts";
export { VideoPlayer } from "./widgets/video-player.ts";
export { CameraSource } from "./widgets/camera-source.ts";
export { Wasm4Console } from "./widgets/wasm4-console.ts";
export { FlashConsole, type FlashConsoleState } from "./widgets/flash-console.ts";
export { PdfPages, PDF_THUMB_WIDTH } from "./widgets/pdf-pages.ts";
export { PdfThumbnails } from "./widgets/pdf-thumbnails.ts";
export {
  TerminalSurface,
  type TerminalKey,
  type TerminalMark,
  type TerminalNotification,
  type TerminalSurfaceOptions,
  type TerminalSurfaceSize,
  type TerminalViewport,
} from "./widgets/terminal-surface.ts";
export { Article } from "./widgets/article.ts";
export { StatusToggle } from "./widgets/status-toggle.ts";
export { StatTile } from "./widgets/stat-tile.ts";
export { Radio } from "./widgets/radio.ts";
export { NavGroup, type NavGroupAction, type NavGroupOptions } from "./widgets/nav-group.ts";
export { Notice } from "./widgets/notice.ts";
export { Badge } from "./widgets/badge.ts";
export { Dot } from "./widgets/dot.ts";
export { InlineCode } from "./widgets/inline-code.ts";
export { Progress } from "./widgets/progress.ts";
export { Slider } from "./widgets/slider.ts";
export { ToolbarSeparator } from "./widgets/toolbar-separator.ts";
export { EmptyState, type EmptyStateVariant } from "./widgets/empty-state.ts";
export { ShareStatus, type ShareStatusInfo } from "./widgets/share-status.ts";
export { Segmented, type SegmentedOptions as SegmentedOpts } from "./widgets/segmented.ts";
export { bindKeyed } from "./bind-keyed.ts";
export { bindWidget } from "./bind-widget.ts";
export { each } from "./each.ts";
export { Widget } from "./widgets/widget.ts";
export { Sizing, effectiveMode } from "./sizing.ts";
export type { AxisSizing, AxisBounds, SizingMode, WidgetSizing } from "./sizing.ts";
export { Surface, type SurfaceOptions } from "./widgets/surface.ts";
export { Overlay, type OverlayOptions } from "./widgets/overlay.ts";
export { DesktopIconLabel } from "./widgets/desktop-icon-label.ts";
export { SelectionMarquee } from "./widgets/selection-marquee.ts";
export { PreviewStamp } from "./widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./widgets/screensaver-backdrop.ts";
export { Box } from "./widgets/box.ts";
export { Button } from "./widgets/button.ts";
export { Canvas, type CanvasPointer, type CanvasSize } from "./widgets/canvas.ts";
export { VectorCanvas } from "./widgets/vector-canvas.ts";
export { Checkbox } from "./widgets/checkbox.ts";
export { CodeBlock } from "./widgets/code-block.ts";
export { PrintHost } from "./widgets/print-host.ts";
export {
  DataTable,
  type DataTableBackgroundContextMenuInfo,
  type DataTableColumn,
  type DataTableRowClickInfo,
  type DataTableRowContextMenuInfo,
} from "./widgets/data-table.ts";
export { FieldLabel } from "./widgets/field-label.ts";
export { FormRow } from "./widgets/form-row.ts";
export {
  Glyph,
  type GlyphComposite,
  type GlyphIcon,
  type GlyphMetrics,
  type GlyphOptions,
  type GlyphSpec,
} from "./widgets/glyph.ts";
export { FileTile, type FileTileBadges, type FileTileSync } from "./widgets/file-tile.ts";
export { HtmlDocument } from "./widgets/html-document.ts";
export { Icon } from "./widgets/icon.ts";
export { Image } from "./widgets/image.ts";
export { Img } from "./widgets/img.ts";
export { IconGrid, type IconGridKeyInput, type IconGridTileOptions } from "./widgets/icon-grid.ts";
export { IconGridLabel } from "./widgets/icon-grid-label.ts";
export { Link } from "./widgets/link.ts";
export { LcdDevice, type LcdDeviceAction } from "./widgets/lcd-device.ts";
export { ListDetail, type ListDetailOptions, type ListDetailOpts } from "./widgets/list-detail.ts";
export { MediaPlayer } from "./widgets/media-player.ts";
export { Panel } from "./widgets/panel.ts";
export { ColorPicker } from "./widgets/color-picker.ts";
export {
  ColorPickerPanel,
  COLOR_PICKER_PALETTE,
  COLOR_PICKER_THEME_TOKENS,
  COLOR_PICKER_TRIGGER,
  normalizeColorHex,
  recentColors,
  resolveThemeColors,
  type ColorChange,
  type ColorPickerPanelOptions,
  type ColorPickerPhase,
  type ColorPickerThemeEntry,
} from "./widgets/color-picker-panel.ts";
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
} from "./widgets/property-grid.ts";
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
} from "./widgets/tool-palette.ts";
export {
  HISTORY_BASE_LABEL,
  HistoryPanel,
  type HistoryPanelOptions,
  type HistoryPanelVersion,
} from "./widgets/history-panel.ts";
export {
  EMPTY_HISTORY_TIMELINE,
  UNLABELED_HISTORY_STEP,
  historyLabelParts,
  type HistoryLabel,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "./history-timeline.ts";
export { Paragraph as Para, Paragraph } from "./widgets/paragraph.ts";
export { SearchField } from "./widgets/search-field.ts";
export { SectionHeader } from "./widgets/section-header.ts";
export {
  SelectList,
  type SelectListItem,
  type SelectListOptions,
  type SelectListOptions as SelectListOpts,
} from "./widgets/select-list.ts";
export { Select } from "./widgets/select.ts";
export type { SelectEntry, SelectHeader, SelectOption } from "./widgets/select-types.ts";
export { Spacer } from "./widgets/spacer.ts";
export { TabbedPane } from "./widgets/tabbed-pane.ts";
export { Table } from "./widgets/table.ts";
export { TableBody } from "./widgets/table-body.ts";
export { TableCell } from "./widgets/table-cell.ts";
export { TableHead } from "./widgets/table-head.ts";
export { TableHeaderCell } from "./widgets/table-header-cell.ts";
export { TableRow } from "./widgets/table-row.ts";
export { Tabs } from "./widgets/tabs.ts";
export { DocumentTabs, type DocumentTab } from "./widgets/document-tabs.ts";
export { TextArea } from "./widgets/text-area.ts";
export { ToolButton } from "./widgets/tool-button.ts";
export { Tree, treeBranchIds, type TreeNode } from "./widgets/tree.ts";
export {
  ViewToggle,
  type ViewToggleOption,
  type ViewToggleOptions,
} from "./widgets/view-toggle.ts";
export { Window, type WindowOptions } from "./widgets/window.ts";
export { Label } from "./widgets/label.ts";
export { Span } from "./widgets/span.ts";
export { GhostButton } from "./widgets/ghost-button.ts";
export { Input } from "./widgets/input.ts";
export {
  Listbox,
  openListbox,
  type ListboxAnchor,
  type ListboxDismissPoint,
  type ListboxHandle,
  type ListboxOptions,
} from "./widgets/listbox.ts";
export {
  openQuickOpen,
  type QuickOpenItem,
  type QuickOpenMode,
  type QuickOpenOptions,
} from "./widgets/quick-open.ts";
export { fuzzyFilter, fuzzyMatch, type FuzzyMatch } from "../std/fuzzy.ts";
export {
  Popover,
  openPopover,
  type PopoverHandle,
  type PopoverOptions,
} from "./widgets/popover.ts";
export {
  EDGE_MARGIN,
  Z_BANDS,
  computePlacement,
  type Bounds,
  type Placement,
  type Viewport,
  type ZBand,
} from "./floating-layer.ts";
export { Toolbar } from "./widgets/toolbar.ts";
export { MenuButton } from "./widgets/menu-button.ts";
export { IconButton } from "./widgets/icon-button.ts";
export { StatusBar } from "./widgets/status-bar.ts";
export { ListRow } from "./widgets/list-row.ts";
export { SplitView, type SplitViewOptions, type SplitViewOpts } from "./widgets/split-view.ts";
export {
  DOCK_DEFAULT_MODE,
  DockLayout,
  type DockFloatHost,
  type DockFloatRequest,
  type DockLayoutOptions,
  type DockPanelSpec,
} from "./widgets/dock-layout.ts";
export {
  DockPanelFrame,
  type DockPanelFrameItem,
  type DockPanelGrip,
} from "./widgets/dock-panel-frame.ts";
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
} from "./dock-layout-model.ts";
export { VirtualList, type VirtualListOptions } from "./widgets/virtual-list.ts";
export {
  HtmlView,
  type HtmlDocumentPopover,
  type HtmlDocumentResource,
  type HtmlIntent,
  type HtmlWord,
} from "./widgets/html-view.ts";
export { Bold } from "./widgets/bold.ts";
export { Sidebar, type SidebarGroup, type SidebarItemSpec } from "./widgets/sidebar.ts";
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
  dangerColor,
  foregroundColor,
  hexColor,
  inheritColor,
  inputColor,
  mixColor,
  rgbColor,
  shareColor,
  ch,
  successColor,
  transparentColor,
  warningColor,
  windowColor,
  type ContextPressSample,
  type DragSample,
  type HoverSample,
  type KeyStrokeSample,
  type PointerPressSample,
  type PressSample,
} from "./widgets/widget.ts";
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
  ThemeColor,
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
} from "./widgets/artboard.ts";
export { DesignSurface } from "./widgets/design-surface.ts";
export {
  WindowFramePreview,
  windowFrameFlags,
  windowFrameInsets,
  type WindowFrameBorder,
  type WindowFrameClientSize,
  type WindowFrameFlags,
  type WindowFrameInsets,
  type WindowFrameLook,
} from "./widgets/window-frame-preview.ts";
export type {
  DesignItem,
  DesignSize,
  DesignRect,
  DesignTool,
  DesignChange,
  DesignHandle,
  DesignContextMenu,
} from "./widgets/design-surface.ts";
export { SlideObjectView } from "./widgets/slide-object-view.ts";
export { nudge as nudgeDesignItems } from "./design-surface-geom.ts";
export { SlidePaintLayer } from "./widgets/slide-paint-layer.ts";
export type { SlidePaintLayerState, SlidePaintLayerChange } from "./widgets/slide-paint-layer.ts";
