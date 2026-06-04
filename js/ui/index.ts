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
  StandardEventProps, BoxController, DrawSurface, DragPayload, EffectAllowed, DropEffect,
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
// FolderView is host-realm too (reads the VFS + subscribes to live changes +
// owns selection) but likewise returns an inert spec — the directory-listing
// body shared by Filer + the file picker.
export { FolderView } from "/js/platform/dom/renderer/widgets/folder-view.tsx";
export type { FolderViewProps, FolderEntry } from "/js/platform/dom/renderer/widgets/folder-view.tsx";
// PathBar — Back/Forward/Up + breadcrumb/type-a-path toolbar (host-realm:
// validates a typed path via vfs.stat). Returns an inert spec.
export { PathBar } from "/js/platform/dom/renderer/widgets/path-bar.tsx";
export type { PathBarProps } from "/js/platform/dom/renderer/widgets/path-bar.tsx";
// Table — declarative data grid (host-realm: sort-state signal + real table
// elements) returning an inert spec. The v2 port of v1's <cb-table>.
export { Table } from "/js/platform/dom/renderer/widgets/table.tsx";
export type { TableProps, TableColumn, TableAlign, TableSort } from "/js/platform/dom/renderer/widgets/table.tsx";
export { Spreadsheet } from "./widgets/spreadsheet.tsx";
export type { SpreadsheetProps } from "./widgets/spreadsheet.tsx";
export { Progress } from "./widgets/progress.tsx";
export type { ProgressProps, ProgressSize } from "./widgets/progress.tsx";
export { Tree } from "./widgets/tree.tsx";
export type { TreeProps, TreeNode, TreeSelectDetail, TreeToggleDetail } from "./widgets/tree.tsx";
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

// Video — the box + control-bar chrome around a native <video> (host realm:
// embeds a native stage; pure inert-spec builder). DOM-only media widget.
export { Video } from "/js/platform/dom/renderer/widgets/video.tsx";
export type { VideoProps } from "/js/platform/dom/renderer/widgets/video.tsx";

// CodeEditor — the framed gutter + code surface chrome around a vendored
// CodeMirror EditorView (host realm; pure inert-spec builder). DOM-only.
export { CodeEditor } from "/js/platform/dom/renderer/widgets/code-editor.tsx";
export type { CodeEditorProps } from "/js/platform/dom/renderer/widgets/code-editor.tsx";

// RichTextEditor — the framed editing-surface chrome around a native
// contenteditable region (host realm; pure inert-spec builder). DOM-only.
export { RichTextEditor } from "/js/platform/dom/renderer/widgets/rich-text-editor.tsx";
export type { RichTextEditorProps } from "/js/platform/dom/renderer/widgets/rich-text-editor.tsx";

// Webview — the bordered frame chrome around a native <iframe> (host realm;
// pure inert-spec builder). DOM-only media widget.
export { Webview } from "/js/platform/dom/renderer/widgets/webview.tsx";
export type { WebviewProps } from "/js/platform/dom/renderer/widgets/webview.tsx";

// The Window widget lives under pc-ui-dom/** because its interaction wiring
// (drag/resize/min/max/close, window-manager registration, cluster/dock reflow)
// needs the realized node — but it still returns an inert ElementSpec, so this
// host-instantiated re-export hands the app compartment a pure data builder,
// never a DOM node.
export { Window } from "/js/platform/dom/renderer/widgets/window.tsx";
// windowPreview — the IDENTICAL window chrome as a pure inert spec (no WM
// registration, position:relative), for the widget-parity gallery cell where the
// live self-registering Window can't render inert. Same titlebar/body/resize
// pixels as Window().
export { windowPreview } from "/js/platform/dom/renderer/widgets/window.tsx";
export type { WindowProps, WindowRef, WindowDocumentChrome } from "/js/platform/dom/renderer/widgets/window.tsx";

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
