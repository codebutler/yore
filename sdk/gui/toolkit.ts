// toolkit.ts — a GPUI-style typed fluent widget toolkit.
//
// There is ZERO CSS — in the toolkit, apps, or a stylesheet. Styling is typed
// fluent methods (`.bg(accentColor(.12))`, `.padX(12)`, `.rounded()`), GPUI-style.
// Pseudo-states (hover / press / focus / selected) are style refinements
// composed in TypeScript and resolved by the renderer.
// Reactivity is the TC39-shaped signal seam (reactive.ts), re-exported so apps
// import only the toolkit. Model: Solid-style fine-grained + persistent tree.
//
// Widgets own a semantic tree, never a native element. The renderer owns DOM
// mechanics, and the semantic Window owns typed title, key, and frame commands.

export { signal, computed, effect, untrack } from "./reactive.ts";
export type { Signal, ReadSignal } from "./reactive.ts";
export { prefersDark } from "./color-scheme.ts";
export { prefersReducedMotion } from "./internal/motion-preference.ts";
export { RichTextEditor } from "./internal/widgets/rich-text-editor.ts";
export { CodeEditor } from "./internal/widgets/code-editor.ts";
export { Sheet } from "./internal/widgets/sheet.ts";
export { Slide } from "./internal/widgets/slide.ts";
export { WebView, type WebViewMessage } from "./internal/widgets/web-view.ts";
export { EngineSurface } from "./internal/widgets/engine-surface.ts";
export { AssistantCharacter } from "./internal/widgets/assistant-character.ts";
export { Form } from "./internal/widgets/form.ts";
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
export { NavGroup, type NavGroupAction, type NavGroupOptions } from "./internal/widgets/nav-group.ts";
export { Notice } from "./internal/widgets/notice.ts";
export { Badge } from "./internal/widgets/badge.ts";
export { Dot } from "./internal/widgets/dot.ts";
export { InlineCode } from "./internal/widgets/inline-code.ts";
export { Progress } from "./internal/widgets/progress.ts";
export { Slider } from "./internal/widgets/slider.ts";
export { ToolbarSeparator } from "./internal/widgets/toolbar-separator.ts";
export { EmptyState, type EmptyStateVariant } from "./internal/widgets/empty-state.ts";
export { ShareStatus, type ShareStatusInfo } from "./internal/widgets/share-status.ts";
export { Segmented, type SegmentedOptions as SegmentedOpts } from "./internal/widgets/segmented.ts";
export { bindKeyed } from "./internal/bind-keyed.ts";
export { bindWidget } from "./internal/bind-widget.ts";
export { each } from "./each.ts";
export { Widget } from "./internal/widgets/widget.ts";
export { Surface, type SurfaceOptions } from "./internal/widgets/surface.ts";
export { Overlay, type OverlayOptions } from "./internal/widgets/overlay.ts";
export { DesktopIconLabel } from "./internal/widgets/desktop-icon-label.ts";
export { SelectionMarquee } from "./internal/widgets/selection-marquee.ts";
export { PreviewStamp } from "./internal/widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./internal/widgets/screensaver-backdrop.ts";
export { Box } from "./internal/widgets/box.ts";
export { Button } from "./internal/widgets/button.ts";
export { Canvas, type CanvasPointer, type CanvasSize } from "./internal/widgets/canvas.ts";
export { VectorCanvas } from "./internal/widgets/vector-canvas.ts";
export { Checkbox } from "./internal/widgets/checkbox.ts";
export { CodeBlock } from "./internal/widgets/code-block.ts";
export {
  DataTable,
  type DataTableBackgroundContextMenuInfo,
  type DataTableColumn,
  type DataTableRowClickInfo,
  type DataTableRowContextMenuInfo,
} from "./internal/widgets/data-table.ts";
export { FieldLabel } from "./internal/widgets/field-label.ts";
export { FormRow } from "./internal/widgets/form-row.ts";
export {
  Glyph,
  type GlyphComposite,
  type GlyphIcon,
  type GlyphMetrics,
  type GlyphOptions,
  type GlyphSpec,
} from "./internal/widgets/glyph.ts";
export { HtmlDocument } from "./internal/widgets/html-document.ts";
export { Icon } from "./internal/widgets/icon.ts";
export { Image } from "./internal/widgets/image.ts";
export { Img } from "./internal/widgets/img.ts";
export { IconGrid, type IconGridKeyInput, type IconGridTileOptions } from "./internal/widgets/icon-grid.ts";
export { IconGridLabel } from "./internal/widgets/icon-grid-label.ts";
export { Link } from "./internal/widgets/link.ts";
export { LcdDevice, type LcdDeviceAction } from "./internal/widgets/lcd-device.ts";
export { ListDetail, type ListDetailOptions, type ListDetailOpts } from "./internal/widgets/list-detail.ts";
export { MediaPlayer } from "./internal/widgets/media-player.ts";
export { Panel } from "./internal/widgets/panel.ts";
export { Paragraph as Para, Paragraph } from "./internal/widgets/paragraph.ts";
export { SearchField } from "./internal/widgets/search-field.ts";
export { SectionHeader } from "./internal/widgets/section-header.ts";
export {
  SelectList,
  type SelectListItem,
  type SelectListOptions,
  type SelectListOptions as SelectListOpts,
} from "./internal/widgets/select-list.ts";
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
export { TextArea } from "./internal/widgets/text-area.ts";
export { ToolButton } from "./internal/widgets/tool-button.ts";
export { Tree, treeBranchIds, type TreeNode } from "./internal/widgets/tree.ts";
export {
  ViewToggle,
  type ViewToggleOption,
  type ViewToggleOptions,
} from "./internal/widgets/view-toggle.ts";
export { Window, type WindowOptions } from "./internal/widgets/window.ts";
export { Label } from "./internal/widgets/label.ts";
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
export { ListRow } from "./internal/widgets/list-row.ts";
export { SplitView, type SplitViewOptions, type SplitViewOpts } from "./internal/widgets/split-view.ts";
export { VirtualList, type VirtualListOptions } from "./internal/widgets/virtual-list.ts";
export {
  HtmlView,
  type HtmlDocumentPopover,
  type HtmlDocumentResource,
  type HtmlIntent,
  type HtmlWord,
} from "./internal/widgets/html-view.ts";
export { Bold } from "./internal/widgets/bold.ts";
export { Sidebar, type SidebarGroup, type SidebarItemSpec } from "./internal/widgets/sidebar.ts";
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
  type PointerPressSample,
  type PressSample,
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
  CanvasKitSurfaceReceipt,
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
  CodeEditorLanguage,
  CodeEditorSelection,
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
  SlideHistoryAction,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlideObjectChange,
  SlidePaintChange,
  SlidePaintTool,
  SlideResult,
  SlideSelectionChange,
  SlideState,
  SlideTextEdit,
  SlideTextRun,
  SlideTool,
  ExternalDropFile,
  FileDragExport,
  FileDragSource,
  FileDropTarget,
  ThemeColor,
} from "../platform/renderer/types.ts";
export type { WindowFrameKeyInfo as WindowKeyInfo } from "../platform/renderer/types.ts";
export { applyReorder } from "./drag-reorder.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";
