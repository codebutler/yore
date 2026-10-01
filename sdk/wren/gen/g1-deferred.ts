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
  "WidgetNode.state",
  "WidgetNode.constructor",
  "WidgetNode.environment",
  "WidgetNode.requireEnvironment",
  "WidgetNode.snapshot",
  "WidgetNode.layout",
  "WidgetNode.sizing",
  "WidgetNode.sizingValue",
  "WidgetNode.paint",
  "WidgetNode.content",
  "WidgetNode.control",
  "WidgetNode.semantics",
  "WidgetNode.interactions",
  "WidgetNode.fileDragSource",
  "WidgetNode.fileDropTarget",
  "WidgetNode.updateControlFromRenderer",
  "WidgetNode.beginContentGeneration",
  "WidgetNode.setInputRouteLead",
  "WidgetNode.whenReady",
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
