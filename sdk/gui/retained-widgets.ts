// Transitional retained-widget aggregation for #950.
//
// Widget implementations live one-per-file in ./widgets. `toolkit.ts` remains
// the existing public application API entrypoint; this barrel exists only
// while retained names that still collide with legacy implementations move
// underneath that API.
// Do not add widget implementations or new long-lived app API here.

export type {
  CanvasPrimitive,
  CodeEditorLanguage,
  CodeEditorSelection,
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
} from "../platform/renderer/types.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";
export { bindKeyed } from "./bind-keyed.ts";
export { each } from "./each.ts";
export { bindRetained } from "./bind-retained.ts";
import { bindRetained } from "./bind-retained.ts";

export * from "./widgets/widget.ts";
import {
  RWidget,
  rAccent,
  rBackground,
  rButton,
  rDanger,
  rForeground,
  rInput,
  rRgb,
  rSuccess,
  rTransparent,
  rWarning,
  rWindow,
} from "./widgets/widget.ts";

export { RBox } from "./widgets/box.ts";
import { RBox } from "./widgets/box.ts";

export { RRow } from "./widgets/row.ts";
import { RRow } from "./widgets/row.ts";

export { RColumn } from "./widgets/column.ts";
import { RColumn } from "./widgets/column.ts";

export { RScrollView } from "./widgets/scroll-view.ts";
import { RScrollView } from "./widgets/scroll-view.ts";

export { RGrid } from "./widgets/grid.ts";
import { RGrid } from "./widgets/grid.ts";

export {
  RIconGrid,
  type IconGridKeyInput,
  type IconGridTileOptions,
  type RIconGridKeyInput,
  type RIconGridTileOptions,
} from "./widgets/icon-grid.ts";
import { RIconGrid } from "./widgets/icon-grid.ts";

export { RIconGridLabel } from "./widgets/icon-grid-label.ts";
import { RIconGridLabel } from "./widgets/icon-grid-label.ts";

export { RStack } from "./widgets/stack.ts";
import { RStack } from "./widgets/stack.ts";

export { RWindow } from "./widgets/window.ts";
import { RWindow } from "./widgets/window.ts";

export { RLabel } from "./widgets/label.ts";
import { RLabel } from "./widgets/label.ts";

export { RSpan } from "./widgets/span.ts";
import { RSpan } from "./widgets/span.ts";

export { RBold } from "./widgets/bold.ts";
import { RBold } from "./widgets/bold.ts";

export { REmptyState } from "./widgets/empty-state.ts";
import { REmptyState } from "./widgets/empty-state.ts";

export { RPanel } from "./widgets/panel.ts";
import { RPanel } from "./widgets/panel.ts";

export { RText } from "./widgets/text.ts";
import { RText } from "./widgets/text.ts";

export { RParagraph } from "./widgets/paragraph.ts";
import { RParagraph } from "./widgets/paragraph.ts";

export { RArticle } from "./widgets/article.ts";
import { RArticle } from "./widgets/article.ts";

export { RHeading } from "./widgets/heading.ts";
import { RHeading } from "./widgets/heading.ts";

export { RIcon } from "./widgets/icon.ts";
import { RIcon } from "./widgets/icon.ts";

export { RGlyph, type RGlyphMetrics, type RGlyphOptions } from "./widgets/glyph.ts";

export { RLink } from "./widgets/link.ts";

export { RImage } from "./widgets/image.ts";
import { RImage } from "./widgets/image.ts";

export { RImg } from "./widgets/img.ts";

export { RMediaPlayer } from "./widgets/media-player.ts";
import { RMediaPlayer } from "./widgets/media-player.ts";

export { RAudioPlayer } from "./widgets/audio-player.ts";
import { RAudioPlayer } from "./widgets/audio-player.ts";

export { RVideoPlayer } from "./widgets/video-player.ts";
import { RVideoPlayer } from "./widgets/video-player.ts";

export { RCameraSource } from "./widgets/camera-source.ts";
import { RCameraSource } from "./widgets/camera-source.ts";

export { RWasm4Console } from "./widgets/wasm4-console.ts";
import { RWasm4Console } from "./widgets/wasm4-console.ts";

export { RFlashConsole } from "./widgets/flash-console.ts";
import { RFlashConsole } from "./widgets/flash-console.ts";

export { RPdfPages, PDF_THUMB_WIDTH } from "./widgets/pdf-pages.ts";
import { RPdfPages } from "./widgets/pdf-pages.ts";

export { RPdfThumbnails } from "./widgets/pdf-thumbnails.ts";
import { RPdfThumbnails } from "./widgets/pdf-thumbnails.ts";

export { RTerminalSurface, type TerminalSurfaceOptions } from "./widgets/terminal-surface.ts";
import { RTerminalSurface } from "./widgets/terminal-surface.ts";

export { RWebView } from "./widgets/web-view.ts";
import { RWebView } from "./widgets/web-view.ts";
export { RContentFrame } from "./widgets/content-frame.ts";
import { RContentFrame } from "./widgets/content-frame.ts";
export { REngineSurface } from "./widgets/engine-surface.ts";
import { REngineSurface } from "./widgets/engine-surface.ts";
export { RHtmlDocument } from "./widgets/html-document.ts";
import { RHtmlDocument } from "./widgets/html-document.ts";

export {
  RHtmlView,
  type HtmlDocumentPopover,
  type HtmlDocumentResource,
  type RHtmlIntent,
  type RHtmlWord,
} from "./widgets/html-view.ts";

export { RRichTextEditor } from "./widgets/rich-text-editor.ts";
import { RRichTextEditor } from "./widgets/rich-text-editor.ts";

export { RCodeEditor } from "./widgets/code-editor.ts";
import { RCodeEditor } from "./widgets/code-editor.ts";

export { RCanvas } from "./widgets/canvas.ts";
import { RCanvas } from "./widgets/canvas.ts";

export { RLcdDevice, type LcdDeviceAction } from "./widgets/lcd-device.ts";
import { RLcdDevice } from "./widgets/lcd-device.ts";

export { RAssistantCharacter } from "./widgets/assistant-character.ts";
import { RAssistantCharacter } from "./widgets/assistant-character.ts";

export { RSeparator } from "./widgets/separator.ts";
import { RSeparator } from "./widgets/separator.ts";

export { RBadge } from "./widgets/badge.ts";
import { RBadge } from "./widgets/badge.ts";

export { RInlineCode } from "./widgets/inline-code.ts";
import { RInlineCode } from "./widgets/inline-code.ts";
export { RCodeBlock } from "./widgets/code-block.ts";
import { RCodeBlock } from "./widgets/code-block.ts";

export { RSpacer } from "./widgets/spacer.ts";
import { RSpacer } from "./widgets/spacer.ts";

export { RSectionHeader } from "./widgets/section-header.ts";
import { RSectionHeader } from "./widgets/section-header.ts";

export {
  RSidebar,
  type RSidebarGroup,
  type RSidebarItemSpec,
  type SidebarGroup,
  type SidebarItemSpec,
} from "./widgets/sidebar.ts";
import { RSidebar } from "./widgets/sidebar.ts";

export { RSplitView, type RSplitViewOptions, type SplitViewOpts } from "./widgets/split-view.ts";
import { RSplitView } from "./widgets/split-view.ts";

export {
  RListDetail,
  type ListDetailOpts,
  type RListDetailOptions,
} from "./widgets/list-detail.ts";
import { RListDetail } from "./widgets/list-detail.ts";

export { RStatTile } from "./widgets/stat-tile.ts";
import { RStatTile } from "./widgets/stat-tile.ts";

export { RTree, treeBranchIds, type RTreeNode, type TreeNode } from "./widgets/tree.ts";
import { RTree } from "./widgets/tree.ts";

export { RFieldset } from "./widgets/fieldset.ts";
import { RFieldset } from "./widgets/fieldset.ts";

export { RForm } from "./widgets/form.ts";
import { RForm } from "./widgets/form.ts";

export { RLegend } from "./widgets/legend.ts";
import { RLegend } from "./widgets/legend.ts";

export { RFieldLabel } from "./widgets/field-label.ts";
import { RFieldLabel } from "./widgets/field-label.ts";

export { RTable } from "./widgets/table.ts";
import { RTable } from "./widgets/table.ts";

export { RTableHead } from "./widgets/table-head.ts";
import { RTableHead } from "./widgets/table-head.ts";

export { RTableBody } from "./widgets/table-body.ts";
import { RTableBody } from "./widgets/table-body.ts";

export { RTableRow } from "./widgets/table-row.ts";
import { RTableRow } from "./widgets/table-row.ts";

export { RTableHeaderCell } from "./widgets/table-header-cell.ts";
import { RTableHeaderCell } from "./widgets/table-header-cell.ts";

export { RTableCell } from "./widgets/table-cell.ts";
import { RTableCell } from "./widgets/table-cell.ts";

export { RFormRow } from "./widgets/form-row.ts";
import { RFormRow } from "./widgets/form-row.ts";

export { RButton } from "./widgets/button.ts";
import { RButton } from "./widgets/button.ts";

export { RGhostButton } from "./widgets/ghost-button.ts";
import { RGhostButton } from "./widgets/ghost-button.ts";
export { RLabeledToolButton } from "./widgets/labeled-tool-button.ts";
import { RLabeledToolButton } from "./widgets/labeled-tool-button.ts";

export { RStatusToggle } from "./widgets/status-toggle.ts";
import { RStatusToggle } from "./widgets/status-toggle.ts";

export { RToolbar } from "./widgets/toolbar.ts";
import { RToolbar } from "./widgets/toolbar.ts";

export { RThrobber } from "./widgets/throbber.ts";
import { RThrobber } from "./widgets/throbber.ts";

export { RToolbarSeparator } from "./widgets/toolbar-separator.ts";
import { RToolbarSeparator } from "./widgets/toolbar-separator.ts";

export { RToolButton } from "./widgets/tool-button.ts";
import { RToolButton } from "./widgets/tool-button.ts";

export { RIconButton } from "./widgets/icon-button.ts";

export { RMenuButton, type RMenuButtonItems } from "./widgets/menu-button.ts";

export { RNavGroup, type RNavGroupAction, type RNavGroupOptions } from "./widgets/nav-group.ts";
import { RNavGroup } from "./widgets/nav-group.ts";

export { RInput } from "./widgets/input.ts";
import { RInput } from "./widgets/input.ts";

export {
  RListbox,
  RListbox as Listbox,
  openListbox,
  type ListboxAnchor,
  type ListboxDismissPoint,
  type ListboxHandle,
  type RListboxOptions,
} from "./widgets/listbox.ts";
export {
  RPopover,
  RPopover as Popover,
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

export { RTextArea } from "./widgets/text-area.ts";
import { RTextArea } from "./widgets/text-area.ts";
export { RSearchField } from "./widgets/search-field.ts";
import { RSearchField } from "./widgets/search-field.ts";

export { RCheckbox } from "./widgets/checkbox.ts";
import { RCheckbox } from "./widgets/checkbox.ts";

export { RRadio } from "./widgets/radio.ts";
import { RRadio } from "./widgets/radio.ts";

export { RSlider } from "./widgets/slider.ts";
import { RSlider } from "./widgets/slider.ts";

export {
  type RSelectEntry,
  type RSelectHeader,
  type RSelectOption,
} from "./widgets/select-types.ts";
export { ROption } from "./widgets/option.ts";
import { ROption } from "./widgets/option.ts";
export { ROptionGroup } from "./widgets/option-group.ts";
import { ROptionGroup } from "./widgets/option-group.ts";
export { RSelect } from "./widgets/select.ts";
import { RSelect } from "./widgets/select.ts";

export { RProgress } from "./widgets/progress.ts";
import { RProgress } from "./widgets/progress.ts";

export { SelectionModel } from "./widgets/selection-model.ts";

export { RList } from "./widgets/list.ts";
import { RList } from "./widgets/list.ts";

export {
  RSelectList,
  type RSelectListItem,
  type RSelectListOptions,
} from "./widgets/select-list.ts";

export { RVirtualList, virtualList, type RVirtualListOptions } from "./widgets/virtual-list.ts";
import { RVirtualList } from "./widgets/virtual-list.ts";

export { RListRow } from "./widgets/list-row.ts";
import { RListRow } from "./widgets/list-row.ts";

export { RStatusBar } from "./widgets/status-bar.ts";
import { RStatusBar } from "./widgets/status-bar.ts";

export {
  RShareStatus,
  type RShareStatusInfo,
  type ShareStatusInfo,
} from "./widgets/share-status.ts";
import { RShareStatus } from "./widgets/share-status.ts";

export { RNotice } from "./widgets/notice.ts";
import { RNotice } from "./widgets/notice.ts";

export { RDot } from "./widgets/dot.ts";
import { RDot } from "./widgets/dot.ts";

export { RTabbedPane } from "./widgets/tabbed-pane.ts";
import { RTabbedPane } from "./widgets/tabbed-pane.ts";
export { RTabs } from "./widgets/tabs.ts";
import { RTabs } from "./widgets/tabs.ts";
export { type RTabOption, type RTabsOptions } from "./widgets/tabs-types.ts";

export {
  RDataTable,
  type RDataTableColumn,
  type RDataTableRowClickInfo,
} from "./widgets/data-table.ts";
import { RDataTable } from "./widgets/data-table.ts";

export { RSegmented } from "./widgets/segmented.ts";
import { RSegmented } from "./widgets/segmented.ts";

export {
  RViewToggle,
  type RViewToggleOption,
  type RViewToggleOptions,
} from "./widgets/view-toggle.ts";

// Stage-1 compatibility surface: these are the existing semantic authoring
// names, backed by retained state. The R-prefixed names remain temporarily for
// already-landed kernel fixtures and disappear once the family migration is
// complete.
export {
  RWidget as Widget,
  RWindow as Window,
  RBox as Box,
  RRow as Row,
  RColumn as Column,
  RScrollView as ScrollView,
  RGrid as Grid,
  RStack as Stack,
  RLabel as Label,
  RSpan as Span,
  RBold as Bold,
  REmptyState as EmptyState,
  RPanel as Panel,
  RText as Text,
  RParagraph as Para,
  RArticle as Article,
  RHeading as Heading,
  RIcon as Icon,
  RImage as Image,
  RMediaPlayer as MediaPlayer,
  RAudioPlayer as AudioPlayer,
  RVideoPlayer as VideoPlayer,
  RCameraSource as CameraSource,
  RWasm4Console as Wasm4Console,
  RFlashConsole as FlashConsole,
  RPdfPages as PdfPages,
  RPdfThumbnails as PdfThumbnails,
  RTerminalSurface as TerminalSurface,
  RWebView as WebView,
  RContentFrame as ContentFrame,
  REngineSurface as EngineSurface,
  RHtmlDocument as HtmlDocument,
  RRichTextEditor as RichTextEditor,
  RCodeEditor as CodeEditor,
  RCanvas as Canvas,
  RLcdDevice as LcdDevice,
  RAssistantCharacter as AssistantCharacter,
  RSeparator as Separator,
  RBadge as Badge,
  RInlineCode as InlineCode,
  RCodeBlock as CodeBlock,
  RSpacer as Spacer,
  RSectionHeader as SectionHeader,
  RSidebar as Sidebar,
  RSplitView as SplitView,
  RListDetail as ListDetail,
  RStatTile as StatTile,
  RIconGrid as IconGrid,
  RIconGridLabel as IconGridLabel,
  RTree as Tree,
  RFieldset as Fieldset,
  RForm as Form,
  RLegend as Legend,
  RFieldLabel as FieldLabel,
  RTable as Table,
  RTableHead as TableHead,
  RTableBody as TableBody,
  RTableRow as TableRow,
  RTableHeaderCell as TableHeaderCell,
  RTableCell as TableCell,
  RFormRow as FormRow,
  RToolbar as Toolbar,
  RThrobber as Throbber,
  RToolbarSeparator as ToolbarSeparator,
  RToolButton as ToolButton,
  RNavGroup as NavGroup,
  RButton as Button,
  RGhostButton as GhostButton,
  RLabeledToolButton as LabeledToolButton,
  RStatusToggle as StatusToggle,
  RInput as Input,
  RTextArea as TextArea,
  RSearchField as SearchField,
  RCheckbox as Checkbox,
  RRadio as Radio,
  RSlider as Slider,
  ROption as Option,
  ROptionGroup as OptionGroup,
  RSelect as Select,
  RProgress as Progress,
  RList as List,
  RVirtualList as VirtualList,
  RListRow as ListRow,
  RStatusBar as StatusBar,
  RShareStatus as ShareStatus,
  RNotice as Notice,
  RDot as Dot,
  RTabs as Tabs,
  RTabbedPane as TabbedPane,
  RDataTable as DataTable,
  RSegmented as Segmented,
  bindRetained as bindWidget,
  rAccent as accent,
  rBackground as background,
  rForeground as fg,
  rWarning as warn,
  rSuccess as success,
  rDanger as danger,
  rWindow as bgWindow,
  rButton as bgButton,
  rInput as bgInput,
  rRgb as rgb,
  rTransparent as transparent,
};
