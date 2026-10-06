// Renderer-owned rich-text capability widget (#950).

import type { StyledDocument } from "../../styled-document.ts";
import { fromRichTextBlocks, toRichTextBlocks } from "../document-blocks.ts";
import type {
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  RichTextAction,
  RichTextContextMenuSample,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextFormatState,
  RichTextHtmlNode,
  RichTextLinkInfo,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextRange,
  RichTextResult,
  RichTextSelection,
  ThemeColor,
} from "../../../platform/renderer/types.ts";
import { Widget, type RightClickSample } from "./widget.ts";

/** A context-menu request over a `RichTextEditor`: where (the same position
 *  and bounds fields as `Widget.onRightClick`'s sample, so a menu opens the
 *  same way over any widget) plus the editing state the menu acts on. The
 *  caret has already moved to the pressed place when it was outside the
 *  selection. */
export interface RichTextContextMenuRequest extends RightClickSample {
  readonly selection: RichTextSelection | null;
  readonly selectedText: string;
  readonly link: RichTextLinkInfo | null;
  readonly embed: RichTextEmbedInfo | null;
  readonly editable: boolean;
}

/** Renderer-owned rich-text editing capability. HTML is the persisted document
 * codec; browser selection, events, sanitizer, embeds, CSS, and native editor
 * lifetime remain below the retained port. */
export class RichTextEditor extends Widget {
  constructor(profile: RichTextProfile) {
    super("rich-text-editor");
    this.flexCol().minH(0).content({ richTextProfile: profile });
    // A Tab stop in its own right: its editable surface is private to the
    // renderer, which forwards traversal focus there. Tab still traverses
    // (no `tabKey("input")`): nothing in the rich-text surface acts on it.
    this.focusStop();
  }

  #result(action: RichTextAction): RichTextResult {
    const response = this.invokeRendererResult({ type: "rich-text", id: this.id, action });
    if (response.type !== "rich-text") throw new Error("renderer returned no rich-text result");
    return response.result;
  }

  #write(action: RichTextAction): this {
    const response = this.invokeRenderer({ type: "rich-text", id: this.id, action });
    if (response.type !== "none")
      throw new Error("renderer returned a value for a rich-text write");
    return this;
  }

  #string(action: RichTextAction): string {
    const result = this.#result(action);
    if (result.type !== "string") throw new Error("renderer returned no rich-text string");
    return result.value;
  }

  /** Capture accepted editing work for persistence. Later input belongs to a
   * later checkpoint; callers must retain request order when writing snapshots. */
  async checkpointHtml(): Promise<string> {
    const result = this.#result({ type: "checkpoint-html" });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text checkpoint");
    return result.value;
  }

  /** Await the accepted export snapshot, resolving live theme colors in the host. */
  async checkpointStandaloneHtml(): Promise<string> {
    const result = this.#result({ type: "checkpoint-html", standalone: true });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text checkpoint");
    return result.value;
  }

  /** Await a plain-data tree snapshot for structured export. */
  async checkpointNodes(): Promise<readonly RichTextHtmlNode[]> {
    const result = this.#result({ type: "checkpoint-nodes" });
    if (result.type !== "nodes-task")
      throw new Error("renderer returned no rich-text node checkpoint");
    return result.value;
  }

  getHtml(): string {
    return this.#string({ type: "read-html" });
  }

  /** The markup for a file that leaves the desktop: every theme colour is
   *  written as the colour it paints now. */
  getStandaloneHtml(): string {
    return this.#string({ type: "read-standalone-html" });
  }

  /** Await document admission and presentation before establishing a save baseline. */
  async loadHtml(html: string): Promise<string> {
    const result = this.#result({ type: "load-html", html });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text load");
    return result.value;
  }

  /** Await remote document admission without resetting an equivalent baseline. */
  async receiveHtml(html: string): Promise<string> {
    const result = this.#result({ type: "receive-html", html });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text receipt");
    return result.value;
  }

  async historyAction(action: "undo" | "redo"): Promise<string> {
    const result = this.#result({ type: "history-action", action });
    if (result.type !== "string-task")
      throw new Error("renderer returned no rich-text history receipt");
    return result.value;
  }

  /** Null identifies the legacy browser owner, which does not expose its stack. */
  history() {
    const result = this.#result({ type: "read-history" });
    if (result.type !== "history") throw new Error("renderer returned no rich-text history");
    return result.value;
  }

  setHtml(html: string): this {
    return this.#write({ type: "set-html", html });
  }

  /** The content as a styled document (runs, headings, lists, quotes, code,
   *  tables). Images and embeds have no styled-document form yet. */
  getDocument(): StyledDocument {
    const result = this.#result({ type: "read-document" });
    if (result.type !== "document") throw new Error("renderer returned no rich-text document");
    return fromRichTextBlocks(result.value);
  }

  /** Replace the content with a styled document (markdownDocument(src)…). */
  setDocument(document: StyledDocument): this {
    return this.#write({ type: "set-document", blocks: toRichTextBlocks(document.blocks) });
  }

  override getText(): string {
    return this.#string({ type: "read-offset-text" });
  }

  plainText(): string {
    return this.#string({ type: "read-plain-text" });
  }

  length(): number {
    const result = this.#result({ type: "read-length" });
    if (result.type !== "number") throw new Error("renderer returned no rich-text length");
    return result.value;
  }

  getNodes(): readonly RichTextHtmlNode[] {
    const result = this.#result({ type: "read-nodes" });
    if (result.type !== "nodes") throw new Error("renderer returned no rich-text nodes");
    return result.value;
  }

  selection(): RichTextSelection | null {
    const result = this.#result({ type: "read-selection" });
    if (result.type !== "selection") throw new Error("renderer returned no rich-text selection");
    return result.value;
  }

  select(selection: RichTextRange): this {
    return this.#write({ type: "set-selection", selection });
  }

  selectedText(): string {
    return this.#string({ type: "read-selected-text" });
  }

  format(command: RichTextFormatCommand, value?: string): this {
    return this.#write({ type: "format", command, ...(value === undefined ? {} : { value }) });
  }

  /** Colour the selection. Pass `colorPaint(color)`: a theme colour or a
   *  light/dark pair stays live in the document, following the accent and
   *  the mode; a fixed colour is stored as itself. */
  textColor(color: ThemeColor): this {
    return this.#write({ type: "text-color", color });
  }

  formatState(commands: readonly RichTextFormatCommand[]): RichTextFormatState {
    const result = this.#result({ type: "read-format-state", commands });
    if (result.type !== "format-state") throw new Error("renderer returned no format state");
    return result.value;
  }

  async insertInline(html: string, at?: RichTextRange): Promise<string> {
    const result = this.#result({
      type: "insert-inline",
      html,
      ...(at === undefined ? {} : { at }),
    });
    if (result.type !== "string-task")
      throw new Error("renderer returned no rich insertion receipt");
    return result.value;
  }

  linkAt(at: number): RichTextLinkInfo | null {
    const result = this.#result({ type: "read-link", at });
    if (result.type !== "link") throw new Error("renderer returned no rich-text link");
    return result.value;
  }

  async setLink(
    range: RichTextRange,
    link: { href: string | null; text?: string },
  ): Promise<string> {
    const result = this.#result({
      type: "set-link",
      range,
      href: link.href,
      ...(link.text === undefined ? {} : { text: link.text }),
    });
    if (result.type !== "string-task") throw new Error("renderer returned no rich link receipt");
    return result.value;
  }

  setHighlights(ranges: readonly RichTextRange[], activeIndex: number): this {
    return this.#write({ type: "set-highlights", ranges, activeIndex });
  }

  clearHighlights(): this {
    return this.#write({ type: "clear-highlights" });
  }

  revealHighlight(index: number): this {
    return this.#write({ type: "reveal-highlight", index });
  }

  /** Await one replacement batch before refreshing search or persisting it. */
  async replaceRanges(ranges: readonly RichTextRange[], text: string): Promise<string> {
    const result = this.#result({ type: "replace-ranges", ranges, text });
    if (result.type !== "string-task")
      throw new Error("renderer returned no rich replacement receipt");
    return result.value;
  }

  replaceRange(range: RichTextRange, text: string): this {
    return this.#write({ type: "replace-range", range, text });
  }

  /** Paste plain text over `range`, line breaks included, leaving the caret
   *  after it. Fires no input event: the caller records the edit. */
  async pasteText(range: RichTextRange, text: string): Promise<string> {
    const result = this.#result({ type: "paste-text", range, text });
    if (result.type !== "string-task") throw new Error("renderer returned no rich paste receipt");
    return result.value;
  }

  selectedEmbed(): RichTextEmbedInfo | null {
    const result = this.#result({ type: "read-selected-embed" });
    if (result.type !== "embed") throw new Error("renderer returned no selected embed");
    return result.value;
  }

  embedRect(embedId: string): Rect | null {
    const result = this.#result({ type: "read-embed-rect", embedId });
    if (result.type !== "rect") throw new Error("renderer returned no embed rectangle");
    return result.value;
  }

  embedLayout(embedId: string): "left" | "right" | "inline" {
    const value = this.#string({ type: "read-embed-layout", embedId });
    if (value !== "left" && value !== "right" && value !== "inline") {
      throw new Error("renderer returned an invalid embed layout");
    }
    return value;
  }

  embedAttr(embedId: string, name: "data-text" | "data-style"): string | null {
    const result = this.#result({ type: "read-embed-attribute", embedId, name });
    if (result.type !== "nullable-string") {
      throw new Error("renderer returned no embed attribute");
    }
    return result.value;
  }

  async replaceEmbed(embedId: string, html: string): Promise<string | null> {
    const result = this.#result({ type: "replace-embed", embedId, html });
    if (result.type !== "nullable-string-task")
      throw new Error("renderer returned no embed receipt");
    return result.value;
  }

  async removeEmbed(embedId: string): Promise<string> {
    const result = this.#result({ type: "remove-embed", embedId });
    if (result.type !== "string-task")
      throw new Error("renderer returned no object deletion receipt");
    return result.value;
  }

  setEmbedSelected(embedId: string | null): this {
    return this.#write({ type: "select-embed", embedId });
  }

  async setEmbedLayout(embedId: string, layout: "left" | "right" | "inline"): Promise<string> {
    const result = this.#result({ type: "set-embed-layout", embedId, layout });
    if (result.type !== "string-task")
      throw new Error("renderer returned no object layout receipt");
    return result.value;
  }

  setEditable(editable: boolean): this {
    this.control({ readOnly: !editable });
    return this.#write({ type: "set-editable", editable });
  }

  hostRect(): Rect {
    const result = this.#result({ type: "read-host-rect" });
    if (result.type !== "rect" || !result.value) {
      throw new Error("renderer returned no rich-text host rectangle");
    }
    return result.value;
  }

  exportPdf(): Promise<Uint8Array> {
    const result = this.#result({ type: "export-pdf" });
    if (result.type !== "bytes-task") throw new Error("renderer returned no PDF task");
    return result.value;
  }

  override focus(): this {
    return this.#write({ type: "focus" });
  }

  onInput(
    handler: (sample: Extract<WidgetEvent, { type: "rich-text-input" }>["sample"]) => void,
  ): this {
    return this.onRichTextInputEvent((event) => handler(event.sample));
  }

  /** Failed host input retains the original rejection value. */
  onError(handler: (error: unknown) => void): this {
    return this.onRichTextErrorEvent((event) => handler(event.error));
  }

  onPaste(handler: (sample: RichTextPasteSample) => RichTextPasteVerdict | void): this {
    return this.onRichTextPasteEvent((event) => ({
      type: "rich-text-paste",
      verdict: handler(event.sample) ?? "default",
    }));
  }

  onSelectionChange(handler: (selection: RichTextSelection | null) => void): this {
    return this.onRichTextSelectionEvent((event) => handler(event.selection));
  }

  /** Show the program's own menu for a right-click (or the menu key) in the
   *  editor; the browser's native menu is suppressed while a handler is set.
   *  Open it with `openContextMenu(request.x, request.y, …)`. */
  onContextMenu(handler: (request: RichTextContextMenuRequest) => void): this {
    return this.onRichTextContextMenuEvent((event) => {
      handler(contextMenuRequest(event.sample, this.measure()));
      return { type: "consume" };
    });
  }

  onLinkClick(handler: (href: string) => boolean): this {
    return this.onRichTextLinkEvent((event) =>
      handler(event.href) ? { type: "consume" } : { type: "ignored" },
    );
  }

  onEmbedClick(
    handler: (embed: (RichTextEmbedInfo & { readonly double: boolean }) | null) => void,
  ): this {
    return this.onRichTextEmbedEvent((event) => handler(event.embed));
  }

  onEmbedGeometry(
    handler: (geometry: { readonly id: string; readonly rect: Rect } | null) => void,
  ): this {
    return this.onRichTextEmbedGeometryEvent((event) => handler(event.geometry));
  }

  onCustomLinkPolicy(handler: (href: string) => boolean): this {
    return this.onRichTextUrlPolicyEvent((event) => ({
      type: "rich-text-url-policy",
      allowed: handler(event.href),
    }));
  }

  onKeys(
    handler: (event: Extract<WidgetEvent, { type: "key" }>) => WidgetEventResponse | void,
  ): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down") return;
      return handler(event);
    });
  }

  onBlur(handler: () => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler();
    });
  }
}

function contextMenuRequest(
  sample: RichTextContextMenuSample,
  bounds: RightClickSample["bounds"],
): RichTextContextMenuRequest {
  return {
    x: sample.clientX,
    y: sample.clientY,
    ...bounds,
    bounds,
    modifiers: sample.modifiers,
    selection: sample.selection,
    selectedText: sample.selectedText,
    link: sample.link,
    embed: sample.embed,
    editable: sample.editable,
  };
}
