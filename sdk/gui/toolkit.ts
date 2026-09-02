// toolkit.ts — a GPUI-style typed fluent widget toolkit that builds real DOM.
//
// There is ZERO CSS — in the toolkit, apps, or a stylesheet. Styling is typed
// fluent methods (`.bg(accent(.12))`, `.padX(12)`, `.rounded()`), GPUI-style.
// Static props resolve to inline `el.style`. Pseudo-states (hover / press /
// focus / selected) are style REFINEMENTS composed in JS — GPUI's model: a
// widget keeps a base style plus overlay layers and re-merges them inline on
// the matching pointer/focus state (see the layer machinery on Widget below).
// Reactivity is the TC39-shaped signal seam (reactive.ts), re-exported so apps
// import only the toolkit. Model: Solid-style fine-grained + persistent tree.
//
// The toolkit talks to the DOM directly — widgets own their element. The single
// seam to the host window is `WindowChrome` from window-chrome.ts (opaque mount
// root + title + key routing),
// which the app fills from its yore-window; the toolkit never imports app chrome.

import { styleKeyframes, type StyleMap as RuleStyleMap, type Keyframes } from "./style-rule.ts";
export { Window } from "./internal/legacy/window.ts";
export { SplitView, type SplitViewOpts } from "./internal/legacy/split-view.ts";
import { prefersReducedMotion } from "./motion-preference.ts";
import { Widget } from "./internal/legacy/widget.ts";
import type { AnimFrame, AnimateOpts } from "./internal/legacy/widget.ts";

export { signal, computed, effect, untrack } from "./reactive.ts";
export type { Signal, ReadSignal } from "./reactive.ts";
export { prefersDark } from "./color-scheme.ts";
export { prefersReducedMotion } from "./motion-preference.ts";
export { Widget, setTooltipProvider } from "./internal/legacy/widget.ts";
export { Box } from "./internal/legacy/box.ts";
export type {
  ClickInfo,
  PressInfo,
  HoverInfo,
  DragInfo,
  DraggableOpts,
  StyleRefinement,
  AnimFrame,
  AnimateOpts,
} from "./internal/legacy/widget.ts";
export {
  accent,
  fg,
  warn,
  success,
  danger,
  share,
  bgButton,
  bgInput,
  bgWindow,
  monoFont,
} from "./internal/legacy/style.ts";
export { RichTextEditor } from "./widgets/rich-text-editor.ts";
export { CodeEditor } from "./widgets/code-editor.ts";
export { WebView } from "./widgets/web-view.ts";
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
export { TerminalSurface, type TerminalSurfaceOptions } from "./widgets/terminal-surface.ts";
export { Article } from "./widgets/article.ts";
export { ContentFrame } from "./widgets/content-frame.ts";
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
// Transitional names for dependency-closed widget subtrees that coexist with
// legacy widgets during #950. Applications still import the existing
// toolkit API entrypoint; implementations remain one-per-file under ./widgets.
export { bindKeyed } from "./bind-keyed.ts";
export { bindWidget } from "./bind-widget.ts";
export { each } from "./each.ts";
export { Widget as RWidget } from "./widgets/widget.ts";
export { Surface, type SurfaceOptions } from "./widgets/surface.ts";
export { Overlay, type OverlayOptions } from "./widgets/overlay.ts";
export { DesktopIconLabel } from "./widgets/desktop-icon-label.ts";
export { SelectionMarquee } from "./widgets/selection-marquee.ts";
export { PreviewStamp } from "./widgets/preview-stamp.ts";
export { ScreensaverBackdrop } from "./widgets/screensaver-backdrop.ts";
export { Box as RBox } from "./widgets/box.ts";
export { Button } from "./widgets/button.ts";
export { Canvas, type CanvasPointer, type CanvasSize } from "./widgets/canvas.ts";
export { Checkbox } from "./widgets/checkbox.ts";
export { CodeBlock } from "./widgets/code-block.ts";
export {
  DataTable,
  type DataTableColumn,
  type DataTableRowClickInfo,
} from "./widgets/data-table.ts";
export { FieldLabel } from "./widgets/field-label.ts";
export { FormRow } from "./widgets/form-row.ts";
export { Glyph, type GlyphMetrics, type GlyphOptions } from "./widgets/glyph.ts";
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
export { TextArea } from "./widgets/text-area.ts";
export { ToolButton } from "./widgets/tool-button.ts";
export { Tree, treeBranchIds, type TreeNode } from "./widgets/tree.ts";
export {
  ViewToggle,
  type ViewToggleOption,
  type ViewToggleOptions,
} from "./widgets/view-toggle.ts";
export { Window as RWindow } from "./widgets/window.ts";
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
export { SplitView as RSplitView, type SplitViewOptions } from "./widgets/split-view.ts";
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
  em,
  fr,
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
  rgbColor,
  ch,
  successColor,
  transparentColor,
  warningColor,
  windowColor,
  type ContextPressSample,
  type DragSample,
  type PointerPressSample,
  type PressSample,
} from "./widgets/widget.ts";
export type {
  CanvasPrimitive,
  CodeEditorCollaborationId,
  CodeEditorLanguage,
  CodeEditorSelection,
  EngineSurfaceId,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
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
export type { KeyInfo, WindowChrome } from "./window-chrome.ts";
export type { PointerSample, PointerStreamOpts } from "../platform/dom.ts";
export { applyReorder } from "./drag-reorder.ts";
export type { ReorderableOpts } from "./drag-reorder.ts";

// ── animation: the public seams (Widget.transition/enter/exit/play live on
// the class above; these three are the free-function half of the surface —
// keyframe REGISTRATION and genuinely imperative motion). No raw CSS string
// ever crosses into app code: `keyframes()` takes typed frame objects (the
// same `StyleMap` shape styleRule() itself uses), and `animate`/`rafTween`
// take plain data, never a DOM `Keyframe`/`KeyframeAnimationOptions` type —
// deliberately, so a toolkit app (compiled DOM-free under
// tsconfig.nodom.json's webworker-only lib) can call them without needing
// lib.dom's Web Animations types to resolve. The DOM types only appear
// inside this file's OWN implementation, which the no-DOM gate ignores
// (scripts/check-app-nodom.mjs only fails on diagnostics under js/apps/).

/** Register a typed `@keyframes` block once in the shared styleRule sheet —
 *  content-deduped (see `keyframesRegisteredName` in style-rule.ts). Returns
 *  a `Keyframes` handle whose `.name` is the ACTUAL registered animation
 *  name (content-hashed, not the raw `name` argument) — pass the handle to
 *  `Widget.play()`, or reference `.name` in a `styleRule()` `animation`
 *  value for a CSS-state-driven loop (Throbber's hover/loading spin). */
export function keyframes(name: string, frames: Record<string, RuleStyleMap>): Keyframes {
  return styleKeyframes(name, frames);
}
export type { Keyframes } from "./style-rule.ts";

/** Awaitable WAAPI wrapper — genuinely imperative motion the CSS-backed
 *  surface above can't express (an ad hoc multi-keyframe sequence driven by
 *  runtime data, not a named, reusable `@keyframes` block). Under
 *  prefers-reduced-motion, jumps straight to the LAST frame's styles and
 *  resolves immediately — no animation runs at all. */
export function animate(w: Widget, frames: AnimFrame[], o: AnimateOpts): Promise<void> {
  if (prefersReducedMotion()) {
    const last = frames[frames.length - 1];
    return last ? w.exit(last, 0) : Promise.resolve();
  }
  return w.animateFrames(frames, o);
}

/** A raw rAF-driven tween: calls `onFrame(t)` once per frame with `t` going
 *  0 → 1 over `ms` milliseconds, resolving after the final frame. For
 *  driving something no CSS/WAAPI primitive fits (a canvas-drawn easing, a
 *  scroll-position tween coupled to app state). Under prefers-reduced-motion,
 *  fires `onFrame(1)` once (the settled end state) and resolves immediately. */
export function rafTween(o: { ms: number; onFrame: (t: number) => void }): Promise<void> {
  if (prefersReducedMotion()) {
    o.onFrame(1);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / o.ms);
      o.onFrame(t);
      if (t < 1) requestAnimationFrame(step);
      else resolve();
    };
    requestAnimationFrame(step);
  });
}
