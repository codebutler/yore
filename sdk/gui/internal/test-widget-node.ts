// A concrete kernel node for exercising retained state and renderer events in tests.
import { widgetKernel } from "./widget-kernel-access.ts";
import { WidgetNode } from "../widget-kernel.ts";
import type { MountedWidgetTree, WidgetMountOptions } from "../widget-kernel.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type { WidgetRenderer } from "../../platform/renderer/types.ts";
import type { WidgetKind } from "../../platform/renderer/types.ts";

export class TestWidgetNode extends WidgetNode {
  public constructor(kind: WidgetKind) {
    super(kind);
  }
  declare public state: WidgetNode["state"];
  override get environment() {
    return super.environment;
  }
  override rendererShowsWebContent(
    ...args: Parameters<WidgetNode["rendererShowsWebContent"]>
  ): ReturnType<WidgetNode["rendererShowsWebContent"]> {
    return super.rendererShowsWebContent(...args);
  }
  override requireEnvironment(
    ...args: Parameters<WidgetNode["requireEnvironment"]>
  ): ReturnType<WidgetNode["requireEnvironment"]> {
    return super.requireEnvironment(...args);
  }
  override get hostServices() {
    return super.hostServices;
  }
  override whenHostServices(
    ...args: Parameters<WidgetNode["whenHostServices"]>
  ): ReturnType<WidgetNode["whenHostServices"]> {
    super.whenHostServices(...args);
    return;
  }
  override snapshot(
    ...args: Parameters<WidgetNode["snapshot"]>
  ): ReturnType<WidgetNode["snapshot"]> {
    return super.snapshot(...args);
  }
  override layout(...args: Parameters<WidgetNode["layout"]>): this {
    return super.layout(...args);
  }
  override sizing(...args: Parameters<WidgetNode["sizing"]>): this {
    return super.sizing(...args);
  }
  override get sizingValue() {
    return super.sizingValue;
  }
  override anchoring(...args: Parameters<WidgetNode["anchoring"]>): this {
    return super.anchoring(...args);
  }
  override get anchoringValue() {
    return super.anchoringValue;
  }
  override anchoredBox(
    ...args: Parameters<WidgetNode["anchoredBox"]>
  ): ReturnType<WidgetNode["anchoredBox"]> {
    return super.anchoredBox(...args);
  }
  override anchorFrameNow(
    ...args: Parameters<WidgetNode["anchorFrameNow"]>
  ): ReturnType<WidgetNode["anchorFrameNow"]> {
    return super.anchorFrameNow(...args);
  }
  override paint(...args: Parameters<WidgetNode["paint"]>): this {
    return super.paint(...args);
  }
  override ownPaintStates(
    ...args: Parameters<WidgetNode["ownPaintStates"]>
  ): ReturnType<WidgetNode["ownPaintStates"]> {
    return super.ownPaintStates(...args);
  }
  override paintStateOverrides(
    ...args: Parameters<WidgetNode["paintStateOverrides"]>
  ): ReturnType<WidgetNode["paintStateOverrides"]> {
    return super.paintStateOverrides(...args);
  }
  override setStateOverrides(...args: Parameters<WidgetNode["setStateOverrides"]>): this {
    return super.setStateOverrides(...args);
  }
  override content(...args: Parameters<WidgetNode["content"]>): this {
    return super.content(...args);
  }
  override control(...args: Parameters<WidgetNode["control"]>): this {
    return super.control(...args);
  }
  override semantics(...args: Parameters<WidgetNode["semantics"]>): this {
    return super.semantics(...args);
  }
  override interactions(...args: Parameters<WidgetNode["interactions"]>): this {
    return super.interactions(...args);
  }
  override onPressEvent(...args: Parameters<WidgetNode["onPressEvent"]>): this {
    return super.onPressEvent(...args);
  }
  override onOutsidePressEvent(...args: Parameters<WidgetNode["onOutsidePressEvent"]>): this {
    return super.onOutsidePressEvent(...args);
  }
  override onContextPressEvent(...args: Parameters<WidgetNode["onContextPressEvent"]>): this {
    return super.onContextPressEvent(...args);
  }
  override onInputEvent(...args: Parameters<WidgetNode["onInputEvent"]>): this {
    return super.onInputEvent(...args);
  }
  override onChangeEvent(...args: Parameters<WidgetNode["onChangeEvent"]>): this {
    return super.onChangeEvent(...args);
  }
  override onKeyEvent(...args: Parameters<WidgetNode["onKeyEvent"]>): this {
    return super.onKeyEvent(...args);
  }
  override onTextInputEvent(...args: Parameters<WidgetNode["onTextInputEvent"]>): this {
    return super.onTextInputEvent(...args);
  }
  override onFocusEvent(...args: Parameters<WidgetNode["onFocusEvent"]>): this {
    return super.onFocusEvent(...args);
  }
  override onWindowTitleLabelEditEvent(
    ...args: Parameters<WidgetNode["onWindowTitleLabelEditEvent"]>
  ): this {
    return super.onWindowTitleLabelEditEvent(...args);
  }
  override onWindowFrameEvent(...args: Parameters<WidgetNode["onWindowFrameEvent"]>): this {
    return super.onWindowFrameEvent(...args);
  }
  override onLinkEvent(...args: Parameters<WidgetNode["onLinkEvent"]>): this {
    return super.onLinkEvent(...args);
  }
  override onImageLoadEvent(...args: Parameters<WidgetNode["onImageLoadEvent"]>): this {
    return super.onImageLoadEvent(...args);
  }
  override onImageErrorEvent(...args: Parameters<WidgetNode["onImageErrorEvent"]>): this {
    return super.onImageErrorEvent(...args);
  }
  override onWordEvent(...args: Parameters<WidgetNode["onWordEvent"]>): this {
    return super.onWordEvent(...args);
  }
  override onRichTextInputEvent(...args: Parameters<WidgetNode["onRichTextInputEvent"]>): this {
    return super.onRichTextInputEvent(...args);
  }
  override onRichTextErrorEvent(...args: Parameters<WidgetNode["onRichTextErrorEvent"]>): this {
    return super.onRichTextErrorEvent(...args);
  }
  override onRichTextPasteEvent(...args: Parameters<WidgetNode["onRichTextPasteEvent"]>): this {
    return super.onRichTextPasteEvent(...args);
  }
  override onRichTextSelectionEvent(
    ...args: Parameters<WidgetNode["onRichTextSelectionEvent"]>
  ): this {
    return super.onRichTextSelectionEvent(...args);
  }
  override onRichTextLinkEvent(...args: Parameters<WidgetNode["onRichTextLinkEvent"]>): this {
    return super.onRichTextLinkEvent(...args);
  }
  override onRichTextContextMenuEvent(
    ...args: Parameters<WidgetNode["onRichTextContextMenuEvent"]>
  ): this {
    return super.onRichTextContextMenuEvent(...args);
  }
  override onRichTextEmbedEvent(...args: Parameters<WidgetNode["onRichTextEmbedEvent"]>): this {
    return super.onRichTextEmbedEvent(...args);
  }
  override onRichTextEmbedGeometryEvent(
    ...args: Parameters<WidgetNode["onRichTextEmbedGeometryEvent"]>
  ): this {
    return super.onRichTextEmbedGeometryEvent(...args);
  }
  override onRichTextUrlPolicyEvent(
    ...args: Parameters<WidgetNode["onRichTextUrlPolicyEvent"]>
  ): this {
    return super.onRichTextUrlPolicyEvent(...args);
  }
  override onCodeEditorHoverPositionEvent(
    ...args: Parameters<WidgetNode["onCodeEditorHoverPositionEvent"]>
  ): this {
    return super.onCodeEditorHoverPositionEvent(...args);
  }
  override onCodeEditorChromeEvent(
    ...args: Parameters<WidgetNode["onCodeEditorChromeEvent"]>
  ): this {
    return super.onCodeEditorChromeEvent(...args);
  }
  override applyEditing(
    ...args: Parameters<WidgetNode["applyEditing"]>
  ): ReturnType<WidgetNode["applyEditing"]> {
    return super.applyEditing(...args);
  }
  override textEditState(
    ...args: Parameters<WidgetNode["textEditState"]>
  ): ReturnType<WidgetNode["textEditState"]> {
    return super.textEditState(...args);
  }
  override onCodeEditorChangeEvent(
    ...args: Parameters<WidgetNode["onCodeEditorChangeEvent"]>
  ): this {
    return super.onCodeEditorChangeEvent(...args);
  }
  override onCodeEditorSelectionEvent(
    ...args: Parameters<WidgetNode["onCodeEditorSelectionEvent"]>
  ): this {
    return super.onCodeEditorSelectionEvent(...args);
  }
  override onCodeEditorFocusEvent(...args: Parameters<WidgetNode["onCodeEditorFocusEvent"]>): this {
    return super.onCodeEditorFocusEvent(...args);
  }
  override onCodeEditorBreakpointEvent(
    ...args: Parameters<WidgetNode["onCodeEditorBreakpointEvent"]>
  ): this {
    return super.onCodeEditorBreakpointEvent(...args);
  }
  override onCodeEditorBreakpointsMovedEvent(
    ...args: Parameters<WidgetNode["onCodeEditorBreakpointsMovedEvent"]>
  ): this {
    return super.onCodeEditorBreakpointsMovedEvent(...args);
  }
  override onCodeEditorHoverEvent(...args: Parameters<WidgetNode["onCodeEditorHoverEvent"]>): this {
    return super.onCodeEditorHoverEvent(...args);
  }
  override onCodeEditorDataTipLinkEvent(
    ...args: Parameters<WidgetNode["onCodeEditorDataTipLinkEvent"]>
  ): this {
    return super.onCodeEditorDataTipLinkEvent(...args);
  }
  override onCodeEditorSubmitEvent(
    ...args: Parameters<WidgetNode["onCodeEditorSubmitEvent"]>
  ): this {
    return super.onCodeEditorSubmitEvent(...args);
  }
  override onCodeEditorHistoryEvent(
    ...args: Parameters<WidgetNode["onCodeEditorHistoryEvent"]>
  ): this {
    return super.onCodeEditorHistoryEvent(...args);
  }
  override onCodeEditorCompletionEvent(
    ...args: Parameters<WidgetNode["onCodeEditorCompletionEvent"]>
  ): this {
    return super.onCodeEditorCompletionEvent(...args);
  }
  override onCodeEditorCodeActionEvent(
    ...args: Parameters<WidgetNode["onCodeEditorCodeActionEvent"]>
  ): this {
    return super.onCodeEditorCodeActionEvent(...args);
  }
  override onCodeEditorTestMarkEvent(
    ...args: Parameters<WidgetNode["onCodeEditorTestMarkEvent"]>
  ): this {
    return super.onCodeEditorTestMarkEvent(...args);
  }
  override onWebViewNavigationEvent(
    ...args: Parameters<WidgetNode["onWebViewNavigationEvent"]>
  ): this {
    return super.onWebViewNavigationEvent(...args);
  }
  override onWebViewLoadEvent(...args: Parameters<WidgetNode["onWebViewLoadEvent"]>): this {
    return super.onWebViewLoadEvent(...args);
  }
  override onWebViewMessageEvent(...args: Parameters<WidgetNode["onWebViewMessageEvent"]>): this {
    return super.onWebViewMessageEvent(...args);
  }
  override onTerminalDataEvent(...args: Parameters<WidgetNode["onTerminalDataEvent"]>): this {
    return super.onTerminalDataEvent(...args);
  }
  override onTerminalResizeEvent(...args: Parameters<WidgetNode["onTerminalResizeEvent"]>): this {
    return super.onTerminalResizeEvent(...args);
  }
  override onTerminalReadyEvent(...args: Parameters<WidgetNode["onTerminalReadyEvent"]>): this {
    return super.onTerminalReadyEvent(...args);
  }
  override onTerminalErrorEvent(...args: Parameters<WidgetNode["onTerminalErrorEvent"]>): this {
    return super.onTerminalErrorEvent(...args);
  }
  override onTerminalTitleEvent(...args: Parameters<WidgetNode["onTerminalTitleEvent"]>): this {
    return super.onTerminalTitleEvent(...args);
  }
  override onTerminalBellEvent(...args: Parameters<WidgetNode["onTerminalBellEvent"]>): this {
    return super.onTerminalBellEvent(...args);
  }
  override onTerminalCwdEvent(...args: Parameters<WidgetNode["onTerminalCwdEvent"]>): this {
    return super.onTerminalCwdEvent(...args);
  }
  override onTerminalClipboardEvent(
    ...args: Parameters<WidgetNode["onTerminalClipboardEvent"]>
  ): this {
    return super.onTerminalClipboardEvent(...args);
  }
  override onTerminalNotificationEvent(
    ...args: Parameters<WidgetNode["onTerminalNotificationEvent"]>
  ): this {
    return super.onTerminalNotificationEvent(...args);
  }
  override onTerminalLinkEvent(...args: Parameters<WidgetNode["onTerminalLinkEvent"]>): this {
    return super.onTerminalLinkEvent(...args);
  }
  override onTerminalMarksEvent(...args: Parameters<WidgetNode["onTerminalMarksEvent"]>): this {
    return super.onTerminalMarksEvent(...args);
  }
  override onTerminalViewportEvent(
    ...args: Parameters<WidgetNode["onTerminalViewportEvent"]>
  ): this {
    return super.onTerminalViewportEvent(...args);
  }
  override onTerminalSearchEvent(...args: Parameters<WidgetNode["onTerminalSearchEvent"]>): this {
    return super.onTerminalSearchEvent(...args);
  }
  override onTerminalKeyEvent(...args: Parameters<WidgetNode["onTerminalKeyEvent"]>): this {
    return super.onTerminalKeyEvent(...args);
  }
  override onMediaLoadedEvent(...args: Parameters<WidgetNode["onMediaLoadedEvent"]>): this {
    return super.onMediaLoadedEvent(...args);
  }
  override onMediaTimeEvent(...args: Parameters<WidgetNode["onMediaTimeEvent"]>): this {
    return super.onMediaTimeEvent(...args);
  }
  override onMediaPlayingEvent(...args: Parameters<WidgetNode["onMediaPlayingEvent"]>): this {
    return super.onMediaPlayingEvent(...args);
  }
  override onMediaPlayResultEvent(...args: Parameters<WidgetNode["onMediaPlayResultEvent"]>): this {
    return super.onMediaPlayResultEvent(...args);
  }
  override onPdfPageHighlightEvent(
    ...args: Parameters<WidgetNode["onPdfPageHighlightEvent"]>
  ): this {
    return super.onPdfPageHighlightEvent(...args);
  }
  override onCanvasWorkerFrameEvent(
    ...args: Parameters<WidgetNode["onCanvasWorkerFrameEvent"]>
  ): this {
    return super.onCanvasWorkerFrameEvent(...args);
  }
  override onCanvasPointerLockEvent(
    ...args: Parameters<WidgetNode["onCanvasPointerLockEvent"]>
  ): this {
    return super.onCanvasPointerLockEvent(...args);
  }
  override onScrollEvent(...args: Parameters<WidgetNode["onScrollEvent"]>): this {
    return super.onScrollEvent(...args);
  }
  override onResizeEvent(...args: Parameters<WidgetNode["onResizeEvent"]>): this {
    return super.onResizeEvent(...args);
  }
  override onVisibilityEvent(...args: Parameters<WidgetNode["onVisibilityEvent"]>): this {
    return super.onVisibilityEvent(...args);
  }
  override onPointerEvent(...args: Parameters<WidgetNode["onPointerEvent"]>): this {
    return super.onPointerEvent(...args);
  }
  override onWheelEvent(...args: Parameters<WidgetNode["onWheelEvent"]>): this {
    return super.onWheelEvent(...args);
  }
  override onDragEvent(...args: Parameters<WidgetNode["onDragEvent"]>): this {
    return super.onDragEvent(...args);
  }
  override onFileDropEvent(...args: Parameters<WidgetNode["onFileDropEvent"]>): this {
    return super.onFileDropEvent(...args);
  }
  override onVectorCanvasPointerEvent(
    ...args: Parameters<WidgetNode["onVectorCanvasPointerEvent"]>
  ): this {
    return super.onVectorCanvasPointerEvent(...args);
  }
  override onVectorCanvasDoubleClickEvent(
    ...args: Parameters<WidgetNode["onVectorCanvasDoubleClickEvent"]>
  ): this {
    return super.onVectorCanvasDoubleClickEvent(...args);
  }
  override fileDragSource(...args: Parameters<WidgetNode["fileDragSource"]>): this {
    return super.fileDragSource(...args);
  }
  override fileDropTarget(...args: Parameters<WidgetNode["fileDropTarget"]>): this {
    return super.fileDropTarget(...args);
  }
  override updateControlFromRenderer(
    ...args: Parameters<WidgetNode["updateControlFromRenderer"]>
  ): ReturnType<WidgetNode["updateControlFromRenderer"]> {
    super.updateControlFromRenderer(...args);
    return;
  }
  override updateContentFromRenderer(
    ...args: Parameters<WidgetNode["updateContentFromRenderer"]>
  ): ReturnType<WidgetNode["updateContentFromRenderer"]> {
    super.updateContentFromRenderer(...args);
    return;
  }
  override beginContentGeneration(
    ...args: Parameters<WidgetNode["beginContentGeneration"]>
  ): ReturnType<WidgetNode["beginContentGeneration"]> {
    return super.beginContentGeneration(...args);
  }
  override setWindowKeyHandler(...args: Parameters<WidgetNode["setWindowKeyHandler"]>): this {
    return super.setWindowKeyHandler(...args);
  }
  override setInputRouteLead(...args: Parameters<WidgetNode["setInputRouteLead"]>): this {
    return super.setInputRouteLead(...args);
  }
  override noteWindowPressActivation(
    ...args: Parameters<WidgetNode["noteWindowPressActivation"]>
  ): ReturnType<WidgetNode["noteWindowPressActivation"]> {
    super.noteWindowPressActivation(...args);
    return;
  }
  override afterMount(
    ...args: Parameters<WidgetNode["afterMount"]>
  ): ReturnType<WidgetNode["afterMount"]> {
    super.afterMount(...args);
    return;
  }
  override whenReady(
    ...args: Parameters<WidgetNode["whenReady"]>
  ): ReturnType<WidgetNode["whenReady"]> {
    return super.whenReady(...args);
  }
  override scrollSmoothlyTo(...args: Parameters<WidgetNode["scrollSmoothlyTo"]>): this {
    return super.scrollSmoothlyTo(...args);
  }
  override printDefaults(
    ...args: Parameters<WidgetNode["printDefaults"]>
  ): ReturnType<WidgetNode["printDefaults"]> {
    return super.printDefaults(...args);
  }
  override invokeRenderer(
    ...args: Parameters<WidgetNode["invokeRenderer"]>
  ): ReturnType<WidgetNode["invokeRenderer"]> {
    return super.invokeRenderer(...args);
  }
  override invokeRendererResult(
    ...args: Parameters<WidgetNode["invokeRendererResult"]>
  ): ReturnType<WidgetNode["invokeRendererResult"]> {
    return super.invokeRendererResult(...args);
  }
  override readMountedWindowState(
    ...args: Parameters<WidgetNode["readMountedWindowState"]>
  ): ReturnType<WidgetNode["readMountedWindowState"]> {
    return super.readMountedWindowState(...args);
  }
  override reviseMountedWindowState(
    ...args: Parameters<WidgetNode["reviseMountedWindowState"]>
  ): ReturnType<WidgetNode["reviseMountedWindowState"]> {
    return super.reviseMountedWindowState(...args);
  }
  override mountedWindowStateRevision(
    ...args: Parameters<WidgetNode["mountedWindowStateRevision"]>
  ): ReturnType<WidgetNode["mountedWindowStateRevision"]> {
    return super.mountedWindowStateRevision(...args);
  }
  override captureMountedWindowState(
    ...args: Parameters<WidgetNode["captureMountedWindowState"]>
  ): ReturnType<WidgetNode["captureMountedWindowState"]> {
    return super.captureMountedWindowState(...args);
  }
  override releaseInputRouteFocus(...args: Parameters<WidgetNode["releaseInputRouteFocus"]>): this {
    return super.releaseInputRouteFocus(...args);
  }
  override mount<TTarget, TTree>(
    renderer: WidgetRenderer<TTarget, TTree>,
    target: TTarget,
    environment?: UiEnvironment,
    options?: WidgetMountOptions,
  ): MountedWidgetTree<TTarget, TTree> {
    return super.mount(renderer, target, environment, options);
  }
  override descendantChanged(
    ...args: Parameters<WidgetNode["descendantChanged"]>
  ): ReturnType<WidgetNode["descendantChanged"]> {
    super.descendantChanged(...args);
    return;
  }
  override onEvent(...args: Parameters<WidgetNode["onEvent"]>): this {
    return super.onEvent(...args);
  }
}

/** Preserve optional query traversal while inspecting a test node's retained state. */
export function optionalTestKernel(node: WidgetNode | null | undefined) {
  return node == null ? undefined : widgetKernel(node);
}
