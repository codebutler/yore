// G1's TEMPORARY list of toolkit exports and members not generated yet
// (docs/superpowers/plans/2026-09-25-wrench-g1.md § 0 ruling 2). Not a tag
// and not an opt-out: every entry is work a later G1 slice does, and the
// last slice deletes this file. An entry that matches nothing any more is a
// generation error (program.ts), so the list only ever shrinks.
//
//   "Name"          an export of a tagged module (a class or a function)
//   "Class.member"  a member TypeScript declares on Class (or a field of a
//                   value interface); `*` matches any run of characters
//
// Grouped by the slice that removes them.

export const G1_DEFERRED: readonly string[] = [
  // G1.x (the kernel): WidgetNode's public members are the renderer's kernel
  // mixed with the app-facing API (the child list, focus, measure, dispose:
  // generated). The rest waits on a kernel slice that makes plumbing
  // non-public.
  "WidgetNode.id",
  "WidgetNode.childNodes",
  "WidgetNode.state",
  "WidgetNode.parent",
  "WidgetNode.constructor",
  "WidgetNode.environment",
  "WidgetNode.requireEnvironment",
  "WidgetNode.lifecycle",
  "WidgetNode.snapshot",
  "WidgetNode.layout",
  "WidgetNode.sizing",
  "WidgetNode.sizingValue",
  "WidgetNode.paint",
  "WidgetNode.content",
  "WidgetNode.control",
  "WidgetNode.semantics",
  "WidgetNode.interactions",
  "WidgetNode.onPress",
  "WidgetNode.onOutsidePress",
  "WidgetNode.onContextPress",
  "WidgetNode.onInputEvent",
  "WidgetNode.onChangeEvent",
  "WidgetNode.onSubmitEvent",
  "WidgetNode.onKeyEvent",
  "WidgetNode.onFocusEvent",
  "WidgetNode.onWindowTitleLabelEditEvent",
  "WidgetNode.onWindowFrameEvent",
  "WidgetNode.onLinkEvent",
  "WidgetNode.onImageLoadEvent",
  "WidgetNode.onImageErrorEvent",
  "WidgetNode.onWordEvent",
  "WidgetNode.onRichTextInputEvent",
  "WidgetNode.onRichTextPasteEvent",
  "WidgetNode.onRichTextSelectionEvent",
  "WidgetNode.onRichTextLinkEvent",
  "WidgetNode.onRichTextContextMenuEvent",
  "WidgetNode.onRichTextEmbedEvent",
  "WidgetNode.onRichTextEmbedGeometryEvent",
  "WidgetNode.onRichTextUrlPolicyEvent",
  "WidgetNode.onCodeEditorChangeEvent",
  "WidgetNode.onCodeEditorSelectionEvent",
  "WidgetNode.onCodeEditorFocusEvent",
  "WidgetNode.onCodeEditorBreakpointEvent",
  "WidgetNode.onCodeEditorBreakpointsMovedEvent",
  "WidgetNode.onCodeEditorHoverEvent",
  "WidgetNode.onCodeEditorDataTipLinkEvent",
  "WidgetNode.onCodeEditorSubmitEvent",
  "WidgetNode.onCodeEditorHistoryEvent",
  "WidgetNode.onCodeEditorCompletionEvent",
  "WidgetNode.onCodeEditorCodeActionEvent",
  "WidgetNode.onWebViewNavigationEvent",
  "WidgetNode.onWebViewLoadEvent",
  "WidgetNode.onWebViewMessageEvent",
  "WidgetNode.onEngineSurfaceStatusEvent",
  "WidgetNode.onEngineSurfaceLocationEvent",
  "WidgetNode.onEngineSurfaceTitleEvent",
  "WidgetNode.onEngineSurfaceNewWindowEvent",
  "WidgetNode.onEngineSurfaceBusyEvent",
  "WidgetNode.onTerminalDataEvent",
  "WidgetNode.onTerminalResizeEvent",
  "WidgetNode.onTerminalReadyEvent",
  "WidgetNode.onTerminalErrorEvent",
  "WidgetNode.onTerminalTitleEvent",
  "WidgetNode.onTerminalBellEvent",
  "WidgetNode.onTerminalCwdEvent",
  "WidgetNode.onTerminalClipboardEvent",
  "WidgetNode.onTerminalNotificationEvent",
  "WidgetNode.onTerminalLinkEvent",
  "WidgetNode.onTerminalMarksEvent",
  "WidgetNode.onTerminalViewportEvent",
  "WidgetNode.onTerminalKeyEvent",
  "WidgetNode.onMediaLoadedEvent",
  "WidgetNode.onMediaTimeEvent",
  "WidgetNode.onMediaPlayingEvent",
  "WidgetNode.onMediaPlayResultEvent",
  "WidgetNode.onCameraStartResultEvent",
  "WidgetNode.onWasm4OpenFileEvent",
  "WidgetNode.onFlashOpenFileEvent",
  "WidgetNode.onFlashStatusEvent",
  "WidgetNode.onPdfLoadEvent",
  "WidgetNode.onPdfLoadErrorEvent",
  "WidgetNode.onPdfPasswordEvent",
  "WidgetNode.onPdfPageEvent",
  "WidgetNode.onPdfZoomEvent",
  "WidgetNode.onPdfFindEvent",
  "WidgetNode.onFlashStateEvent",
  "WidgetNode.onCanvasWorkerFrameEvent",
  "WidgetNode.onCanvasPointerLockEvent",
  "WidgetNode.onScrollEvent",
  "WidgetNode.onResizeEvent",
  "WidgetNode.onVisibilityEvent",
  "WidgetNode.onPointerEvent",
  "WidgetNode.onWheelEvent",
  "WidgetNode.onDragEvent",
  "WidgetNode.onFileDropEvent",
  "WidgetNode.onSheetSelectionChangeEvent",
  "WidgetNode.onSheetCellCommitEvent",
  "WidgetNode.onSheetResizeEvent",
  "WidgetNode.onSheetImageActionEvent",
  "WidgetNode.onSheetClearEvent",
  "WidgetNode.onSheetFillEvent",
  "WidgetNode.onSheetHistoryEvent",
  "WidgetNode.onSlideTextEditEvent",
  "WidgetNode.onSlidePaintLayerChangeEvent",
  "WidgetNode.onSlidePlayLinkEvent",
  "WidgetNode.onSlidePlayNavigationEvent",
  "WidgetNode.onSlidePlayStopEvent",
  "WidgetNode.onVectorCanvasPointerEvent",
  "WidgetNode.onVectorCanvasDoubleClickEvent",
  "WidgetNode.onVectorCanvasTextEditEvent",
  "WidgetNode.fileDragSource",
  "WidgetNode.fileDropTarget",
  "WidgetNode.updateControlFromRenderer",
  "WidgetNode.own",
  "WidgetNode.beginContentGeneration",
  "WidgetNode.flush",
  "WidgetNode.setInputRouteLead",
  "WidgetNode.whenReady",
  "WidgetNode.activate",
  "WidgetNode.measureLayout",
  "WidgetNode.scrollTo",
  "WidgetNode.scrollToEnd",
  "WidgetNode.textSelection",
  "WidgetNode.setTextSelection",
  "WidgetNode.capturePointer",
  "WidgetNode.releasePointer",
  "WidgetNode.writeClipboard",
  "WidgetNode.mount",
  // MarkdownView renders styled documents (styled-document.ts): its look
  // and resources are records the generator cannot map yet (a Map, a
  // Length-or-number union, an embed callback).
  // G1 leftovers part 2b: Widget members that need a reshape before they
  // cross (builder callbacks, binds with no fluent setter, anonymous
  // gradient stops, mixed-unit motion frames, callback option bags, and the
  // box Shadow whose name gui/drawing's Shadow already has).
  // G1.6: bindings of members not generated yet (or with no fluent setter:
  // the kernel's semantic slots, style refinements).
  "Select.bindCaretVisible",
  // G1.6: the rest of Window's frame API (G1.2 generated what a window
  // built in code needs: new, title, show, setBodySize, activate, the
  // visible/active/minimized reads).
  "Window.frameId",
  "Window.onFramePointerEvent",
  "Window.group",
  "Window.isGroupLead",
  "Window.showsInTaskbar",
  "Window.isDocument",
  "Window.iconImage",
  "Window.isOnCurrentWorkspace",
  "Window.instanceKey",
  "Window.selectInputLead",
  "Window.authoredGeometry",
  "Window.beginTitleEdit",
  "Window.onFrameEvent",
  "Window.configure",
  "Window.setIconImage",
  "Window.frameState",
  "Window.frameStateRevision",
  "Window.applyFrameState",
  "Window.deferReveal",
  "Window.captureFrameTransition",
  "Window.reveal",
  "Window.toggleCollapse",
  "Window.setDragClamp",
  "Window.setSnapToGrid",
  // G1.5: builder callbacks (`when(cond) { |w| … }`) and option objects of
  // gesture callbacks become values too.
  // G1.6…: the rest of the toolkit's widgets, by family.
  "SlideObjectView",
  "SlidePaintLayer",
  // A shared-editing session's id (YoreLink): a script has no session to
  // bind a CodeEditor to yet.
  "CodeEditor.collaboration",
  // RichTextEditor's handlers that answer (a paste verdict, "this link is
  // handled"): a script's block cannot answer in time. Page's hooks; they
  // need samples with @wren-local answers before they can cross.
  "RichTextEditor.onPaste",
  "RichTextEditor.onLinkClick",
  "RichTextEditor.onCustomLinkPolicy",
  // WebView's messages can carry transferred bytes nested in a record
  // (Retro posts its ROM that way), which cannot cross to Wren: they need a
  // message shape with the bytes beside the record.
  "WebView.postMessage",
  "WebView.onMessage",
];
