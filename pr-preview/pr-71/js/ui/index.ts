// The `pc-ui` module specifier (resolved by the SES module map).
// Full primitive surface + styled() factory + foundation widgets (VStack/HStack/
// Grid, Label, Icon, Button, Tooltip) + Window (chrome + drag/resize/min/max/
// close + lifecycle hooks + cluster/dock wiring) + AppRoot (theme overrides +
// app context).
export {
  Box, Text, Image, Canvas, Input, TextArea, Checkbox, Radio, Range,
  NativeSelect, FileInput,
} from "./primitives.ts";
export { styled } from "./styled.ts";
export type {
  ElementSpec, WidgetTree, StyleObject, StyleValue, Widget,
  StandardEventProps, BoxHandle, CanvasController, DrawSurface, DragPayload, EffectAllowed, DropEffect,
} from "./types.ts";
export { defineRecipe, defineSlotRecipe } from "./recipe.ts";
export type { RecipeConfig, RecipeProps, SlotRecipeConfig } from "./recipe.ts";
// Shared DnD MIME contracts (renderer-neutral string constants) so a drag source
// and a drop target in different surfaces agree on the payload format.
export { DRAG_PATH_MIME } from "./dnd.ts";

// ── Foundation widgets ────────────────────────────────────────────────────────
// Thin compositions over the primitives above. Each returns an inert ElementSpec.
export { VStack, HStack, Grid } from "./widgets/stack.tsx";
export type { StackProps, GridProps } from "./widgets/stack.tsx";
export { Toast } from "./widgets/toast.tsx";
export type { ToastProps, ToastAction } from "./widgets/toast.tsx";
export { Label } from "./widgets/label.tsx";
export type { LabelProps, LabelVariant, LabelSize } from "./widgets/label.tsx";
export { Icon } from "./widgets/icon.tsx";
export type { IconProps } from "./widgets/icon.tsx";
export { Button } from "./widgets/button.tsx";
export type { ButtonProps, ButtonVariant, ButtonSize } from "./widgets/button.tsx";
export { Tooltip, TooltipBubble, TOOLTIP_BUBBLE_STYLE } from "./widgets/tooltip.tsx";
export type { TooltipProps, TooltipBubbleProps } from "./widgets/tooltip.tsx";

// ── Navigation/data widgets ───────────────────────────────────────────────────
export { Statusbar } from "./widgets/statusbar.tsx";
export type { StatusbarProps } from "./widgets/statusbar.tsx";
export { Sidebar, SidebarSection, SidebarItem } from "./widgets/sidebar.tsx";
export type {
  SidebarProps, SidebarSectionProps, SidebarItemProps, SidebarVariant, SidebarDensity,
} from "./widgets/sidebar.tsx";
export { Toolbar } from "./widgets/toolbar.tsx";
export type { ToolbarProps, ToolbarVariant, ToolbarDensity } from "./widgets/toolbar.tsx";
export { ToolButton } from "./widgets/tool-button.tsx";
export type { ToolButtonProps } from "./widgets/tool-button.tsx";
export { ListTile } from "./widgets/list-tile.tsx";
export type { ListTileProps, ListTileLayout } from "./widgets/list-tile.tsx";
// ListView is host-realm (pc-ui-dom) — needs the scroll container + scrollTop
// signal — but returns an inert spec, so the compartment gets a pure builder.
export { ListView } from "/js/platform/dom/renderer/widgets/list-view.tsx";
export type { ListViewProps } from "/js/platform/dom/renderer/widgets/list-view.tsx";
// FolderView is INERT — the directory-listing body shared by Filer + the file
// picker. The host (Filer) owns the VFS list + live subscription + per-entry
// glyph resolution + the selection set and supplies them as controlled props
// (entries/selected); the widget only renders + emits intents.
export { FolderView } from "./widgets/folder-view.tsx";
export type { FolderViewProps, FolderEntry, ComposedGlyph } from "./widgets/folder-view.tsx";
// Marquee is INERT — the rubber-band selection band + its pure geometry/hit-test
// helpers. The consumer (desktop) owns the drag (pc-os/pointer beginDrag) and
// renders <Marquee> in its own scene, so the band lives in the consumer's local
// stacking context (under windows, per v1) — never a platform-painted float.
export { Marquee, marqueeRect, marqueeHits } from "./widgets/marquee.tsx";
export type { MarqueeProps, MarqueeRect, MarqueeTarget } from "./widgets/marquee.tsx";
// PathBar — Back/Forward/Up + breadcrumb/type-a-path toolbar. INERT: the host
// validates a typed path (validateFolder prop, via its own pc-os/vfs.stat).
export { PathBar } from "./widgets/path-bar.tsx";
export type { PathBarProps } from "./widgets/path-bar.tsx";
// Table — declarative data grid (host-realm: sort-state signal + real table
// elements) returning an inert spec. The v2 port of v1's <cb-table>.
export { Table } from "./widgets/table.tsx";
export type { TableProps, TableColumn, TableAlign, TableSort } from "./widgets/table.tsx";
export { Spreadsheet } from "./widgets/spreadsheet.tsx";
export type { SpreadsheetProps } from "./widgets/spreadsheet.tsx";
export { Progress } from "./widgets/progress.tsx";
export type { ProgressProps, ProgressSize } from "./widgets/progress.tsx";
export { Tree } from "./widgets/tree.tsx";
export type { TreeProps, TreeNode, TreeSelectDetail, TreeToggleDetail } from "./widgets/tree.tsx";
export { SeekBar } from "./widgets/seek-bar.tsx";
export type { SeekBarProps } from "./widgets/seek-bar.tsx";
export { FormField } from "./widgets/form-field.tsx";
export type { FormFieldProps } from "./widgets/form-field.tsx";
export { Autocomplete } from "./widgets/autocomplete.tsx";
export type { AutocompleteProps } from "./widgets/autocomplete.tsx";
export { TokenField } from "./widgets/token-field.tsx";
export type { TokenFieldProps } from "./widgets/token-field.tsx";
export { Identicon } from "./widgets/identicon.tsx";
export type { IdenticonProps } from "./widgets/identicon.tsx";

// ── Form widgets ─────────────────────────────────────────────────────────────
export { TextField } from "./widgets/text-field.tsx";
export type { TextFieldProps, TextFieldVariant } from "./widgets/text-field.tsx";
export { Slider } from "./widgets/slider.tsx";
export type { SliderProps } from "./widgets/slider.tsx";
export { Select } from "./widgets/select.tsx";
export type { SelectProps, SelectOption } from "./widgets/select.tsx";
export { TimePicker } from "./widgets/time-picker.tsx";
export type { TimePickerProps } from "./widgets/time-picker.tsx";

// ── Content widgets ──────────────────────────────────────────────────────────
export { Badge } from "./widgets/badge.tsx";
export type { BadgeProps, BadgeVariant } from "./widgets/badge.tsx";
export { Banner } from "./widgets/banner.tsx";
export type { BannerProps, BannerVariant } from "./widgets/banner.tsx";
export { Chip } from "./widgets/chip.tsx";
export type { ChipProps, ChipVariant } from "./widgets/chip.tsx";

// ── Layout / chrome widgets ──────────────────────────────────────────────────
export { Card } from "./widgets/card.tsx";
export type { CardProps, CardVariant } from "./widgets/card.tsx";
export { Expander } from "./widgets/expander.tsx";
export type { ExpanderProps } from "./widgets/expander.tsx";
export { Splitter } from "./widgets/splitter.tsx";
export type { SplitterProps, SplitterOrientation } from "./widgets/splitter.tsx";
export { Divider } from "./widgets/divider.tsx";
export type { DividerProps, DividerVariant, DividerOrientation } from "./widgets/divider.tsx";

// ── Navigation / selection widgets ───────────────────────────────────────────
export { Menu } from "./widgets/menu.tsx";
export type { MenuProps, MenuItem, MenuHeader, MenuSeparator, MenuEntry } from "./widgets/menu.tsx";
export { ContextMenu } from "./widgets/context-menu.tsx";
export type { ContextMenuProps } from "./widgets/context-menu.tsx";
export { Popover } from "./widgets/popover.tsx";
export type { PopoverProps, PopoverPlacement } from "./widgets/popover.tsx";
export { Tabs, Tab } from "./widgets/tabs.tsx";
export type { TabsProps, TabProps, TabsVariant } from "./widgets/tabs.tsx";

// ── Utilities ────────────────────────────────────────────────────────────────
// Pure display helpers exposed so app compartments can import them from `pc-ui`
// without reaching outside their confinement root into /js/lib/util/*.
export { formatBytes } from "/js/lib/util/format.ts";

// ── Data widgets ─────────────────────────────────────────────────────────────
export { Empty } from "./widgets/empty.tsx";
export type { EmptyProps, EmptyVariant, EmptySize } from "./widgets/empty.tsx";

// Img — the Media-group raster image widget: a fixed box + object-fit around a
// native <img> (chrome-only — the bitmap pixels are the browser's). Pure
// inert-spec builder over the Image primitive.
export { Img } from "./widgets/img.tsx";
export type { ImgProps, ImgFit } from "./widgets/img.tsx";

// Video — the box + control-bar chrome that frames a native <video> tag. Pure
// inert-spec builder; the renderer realizes the <video> leaf.
export { Video } from "./widgets/video.tsx";
export type { VideoProps } from "./widgets/video.tsx";

// CodeEditor — a functional CodeMirror 6 editor. HOST-realm (CM owns its own
// DOM); returns an inert spec + an inert controller, so the compartment gets a
// pure builder. CM lazy-loads on first mount, so this re-export adds no boot
// cost. (The widget-gallery's static parity stand-in is CodeEditorSurface,
// local to that app — js/apps/widget-gallery/code-editor-surface.tsx.)
export { CodeEditor } from "/js/platform/dom/renderer/widgets/code-editor.tsx";
export type { CodeEditorProps, CodeEditorController, CodeEditorLanguage } from "/js/platform/dom/renderer/widgets/code-editor.tsx";

// Webview — a functional sandboxed <iframe> (Text preview, Surf, Quick Look).
// HOST-realm (the iframe is a real host node); returns an inert spec + an inert
// controller (setSrcdoc). The widget-gallery's static parity stand-in is
// WebviewSurface, local to that app (js/apps/widget-gallery/webview-surface.tsx).
export { Webview } from "/js/platform/dom/renderer/widgets/web-view.tsx";
export type { WebviewProps, WebviewController } from "/js/platform/dom/renderer/widgets/web-view.tsx";

// RichTextEditor — a functional contenteditable WYSIWYG surface (Page, later
// Write/Slide). HOST-realm (the browser owns contenteditable + execCommand); the
// app drives it through an inert controller (getHtml/setHtml/exec/queryState).
export { RichTextEditor } from "/js/platform/dom/renderer/widgets/rich-text-editor.tsx";
export type { RichTextEditorProps, RichTextController } from "/js/platform/dom/renderer/widgets/rich-text-editor.tsx";

// PdfView — a functional continuous-scroll PDF surface (Viewer). HOST-realm
// (pdf.js owns a Worker + canvas rendering); the app feeds it bytes via
// pc-os/vfs.readBytes and drives it through an inert controller
// (load/setScale/setFit/goToPage). pdf.js lazy-loads on first load().
export { PdfView } from "/js/platform/dom/renderer/widgets/pdf-view.tsx";
export type { PdfViewProps, PdfViewController, PdfFitMode, PdfOutlineNode } from "/js/platform/dom/renderer/widgets/pdf-view.tsx";

// The Window WIDGET lives under platform/dom/** because its interaction wiring
// (drag/resize/min/max/close, window-manager registration, cluster/dock reflow)
// needs the realized node — but it still returns an inert ElementSpec, so this
// host-instantiated re-export hands the app compartment a pure data builder,
// never a DOM node. Its CHROME BUILDERS + prop types are realm-agnostic (no DOM)
// and live in js/ui/widgets/window-chrome.tsx; windowPreview (the wiring-free
// static chrome for the gallery) is one of them.
export { Window } from "/js/platform/dom/renderer/widgets/window.tsx";
export { windowPreview } from "./widgets/window-chrome.tsx";
export type { WindowProps, WindowRef, WindowDocumentChrome, WindowGeometry } from "./widgets/window-chrome.tsx";

// AppRoot — optional app-level wrapper for theme CSS-var overrides + app context.
// A pure widget (returns an inert Box spec). Apps that don't override chrome
// simply return their Window directly; the system wraps it in an implicit
// AppRoot({ id: manifestId }).
export { AppRoot } from "./widgets/app-root.tsx";
export type { AppRootProps, ThemeOverride } from "./widgets/app-root.tsx";

// Dialog — the system alert/confirm/custom dialog chrome (window frame +
// scanline titlebar + action row). A pure inert-spec builder; the imperative
// pc-os/dialog facade composes it. The v2 port of v1's cb-window.cb-dialog
// (js/dialog.js + css/cb-dialog.css).
export { Dialog } from "./widgets/dialog.tsx";
export type { DialogProps, DialogButton, DialogButtonKind } from "./widgets/dialog.tsx";

// DocumentWindow — the file-backed editor window chrome (scanline titlebar +
// four pixel-art chrome squares + the icon|label|chevron document-title pill +
// the unsaved-changes close-button red tint + resize handle). A pure inert-spec
// builder. The v2 port of v1's cb-window document chrome (js/document-window.js
// + js/components/cb-window.js + css/cb-window.css).
export { DocumentWindow } from "./widgets/document-window.tsx";
export type { DocumentWindowProps } from "./widgets/document-window.tsx";
