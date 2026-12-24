// Renderer-owned rich-text capability widget (#950).

import { richTextFailure, type RichTextFailure } from "../rich-text-failure.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import type { StyledDocument } from "../../styled-document.ts";
import { fromRichTextBlocks, toRichTextBlocks } from "../document-blocks.ts";
import type {
  RichTextChange,
  RichTextDocumentSnapshot,
  RichTextHistory,
  RichTextHistoryOwner,
  RichTextHistoryStep,
  RichTextInputSample,
  RichTextReceipt,
  RichTextState,
  RichTextTreeNode,
} from "../../../platform/renderer/rich-text-contract.ts";
import type {
  Rect,
  WidgetEvent,
  WidgetEventResponse,
  RichTextAction,
  RichTextContextMenuSample,
  RichTextEmbedClick,
  RichTextEmbedInfo,
  RichTextFormatCommand,
  RichTextFormatState,
  RichTextLinkInfo,
  RichTextPasteSample,
  RichTextPasteVerdict,
  RichTextProfile,
  RichTextRange,
  RichTextResult,
  RichTextSelection,
  ThemeColor,
} from "../../../platform/renderer/types.ts";
import { Widget, type EditOperation, type RightClickSample } from "./widget.ts";
import { signal, untrack } from "../../../std/signal.ts";
import {
  clipboardAvailable,
  claimEditingKeys,
  readEditClipboardRich,
  textEditsChanged,
  watchTextEdits,
} from "../edit-operations.ts";
import { richTextKeyDefault } from "../text-keys.ts";
import { HandlerSlot } from "../listeners.ts";
import {
  evaluateRichTextPastePolicy,
  evaluateRichTextSchemes,
  normalizeSchemes,
  setRichTextDeclaredPolicy,
  type RichTextDeclaredPolicy,
  type RichTextKeyPolicyRule,
  type RichTextPastePolicy,
} from "../rich-text-policy.ts";

export type { RichTextKeyPolicyRule, RichTextPastePolicy };

/** A key the rich-text editor reports to its `onKeys` handler (a key-down,
 *  with the widget's value-event fields). */
export type RichTextKeyEvent = Extract<WidgetEvent, { type: "key" }>;

/** Where an embed is now (`onEmbedGeometry`). */
export interface RichTextEmbedGeometry {
  /** The embed's id. */
  readonly id: string;
  /** Where it is on screen. */
  readonly rect: Rect;
}

/** A context-menu request over a `RichTextEditor`: where (the same position
 *  and bounds fields as `Widget.onRightClick`'s sample, so a menu opens the
 *  same way over any widget) plus the editing state the menu acts on. The
 *  caret has already moved to the pressed place when it was outside the
 *  selection. */
export interface RichTextContextMenuRequest extends RightClickSample {
  /** The selection when it was pressed, or null. */
  readonly selection: RichTextSelection | null;
  /** The selected text. */
  readonly selectedText: string;
  /** The link under the pressed place, or null. */
  readonly link: RichTextLinkInfo | null;
  /** The embed under the pressed place, or null. */
  readonly embed: RichTextEmbedInfo | null;
  /** Whether the text can be edited. */
  readonly editable: boolean;
}

/**
 * A word processor's page: styled text with headings, lists, links, colours
 * and floating embeds, shared as HTML with existing peers. Formatting commands
 * act on the selection. The browser's editing surface stays in the renderer.
 *
 * @example
 * ```wren
 * import "gui/content" for RichTextEditor
 * var page = RichTextEditor.new("word-processor")
 * page.onSelectionChange {|e| System.print(e == null ? "none" : e.from) }
 * ```
 *
 * @wren-control icon=edit-box size=320x200 min=80x60 event=Input
 * @wren-category Content
 */
export class RichTextEditor extends Widget {
  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    return richTextKeyDefault(sample);
  }
  readonly #profile: RichTextProfile;

  /** An empty editor with a profile's look and commands (`word-processor`,
   *  the one there is, when none is given: a Wrench form's editor). */
  constructor(profile: RichTextProfile = "word-processor") {
    super("rich-text-editor");
    this.#profile = profile;
    this.flexCol().minH(0).content({ richTextProfile: profile });
    // A Tab stop in its own right: its editable surface is private to the
    // renderer, which forwards traversal focus there. Tab traverses (no
    // `tabKey("input")`) except where the document takes it: in a list item
    // it indents (Shift+Tab outdents), in a table cell it moves to the next
    // cell (rich-tab-target.ts). The renderer answers from the presented
    // document, so a Tab it does not take still moves the focus on.
    this.focusStop();
    this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Tab" || event.composing) return;
      const { ctrl, meta, alt, shift } = event.modifiers;
      if (ctrl || meta || alt || this.lifecycle !== "mounted") return;
      const result = this.#result({ type: "tab", backward: shift });
      if (result.type !== "boolean") throw new Error("renderer returned no rich-text Tab answer");
      return result.value ? { type: "consume" } : undefined;
    });
    this.#offerEditCommands();
  }

  /** The selection the renderer last reported. */
  readonly #editSelection = signal<RichTextSelection | null>(null);

  /** The standard Edit commands (Undo, Copy…) act on the page through its
   *  own operations; its editing keys (⌘C, ⌘Z…) stay with it. */
  #offerEditCommands(): void {
    claimEditingKeys(this);
    this.onRichTextSelectionEvent((event) => {
      this.#editSelection.set(event.selection);
    });
    this.onRichTextInputEvent(() => {
      textEditsChanged(this);
    });
    this.deriveEditOperations(() => this.#editOperationsNow());
    this.onEditCommand((operation) => void this.#performEdit(operation));
  }

  #editOperationsNow(): EditOperation[] {
    watchTextEdits(this);
    const selection = this.#editSelection.get();
    if (this.lifecycle !== "mounted") return [];
    const editable = this.#editable;
    const selected = selection !== null && selection.to > selection.from;
    const clipboard = clipboardAvailable();
    // A browser-owned history (the DOM's legacy editor) reads as null: its
    // Undo and Redo stay its own keys. This can run inside a focus change,
    // so a renderer that cannot answer means no history, not a failed change.
    let history: ReturnType<RichTextEditor["history"]> = null;
    try {
      history = untrack(() => this.history());
    } catch (error) {
      console.warn("[edit-commands] the rich-text editor's history could not be read", error);
    }
    const operations: EditOperation[] = [];
    if (editable && history && history.undo.length) operations.push("undo");
    if (editable && history && history.redo.length) operations.push("redo");
    if (editable && selected && clipboard) operations.push("cut");
    if (selected && clipboard) operations.push("copy");
    if (editable && selection && clipboard) operations.push("paste");
    operations.push("select-all");
    return operations;
  }

  async #performEdit(operation: EditOperation): Promise<void> {
    if (this.lifecycle !== "mounted") return;
    const selection = this.selection() ?? untrack(() => this.#editSelection.get());
    const before = operation === "paste" ? this.plainText() : null;
    const selectionStillCurrent = () => {
      if (this.lifecycle !== "mounted" || !this.#editable || this.plainText() !== before)
        return false;
      const current = this.selection();
      return current?.from === selection?.from && current?.to === selection?.to;
    };
    try {
      switch (operation) {
        case "undo":
        case "redo":
          await this.historyAction(operation);
          break;
        case "select-all":
          this.select({ from: 0, to: this.length() });
          break;
        // Copy and Cut go through the renderer's own clipboard path, the one
        // the keys take: it writes the rich clipboard (text/plain and
        // text/html, theme colours resolved) and, for Cut, removes the
        // selection and reports `deleteByCut` as input. A plain
        // `selectedText()` write would lose the formatting.
        case "copy":
          if (selection && selection.to > selection.from) this.format("copy");
          break;
        case "cut":
          if (selection && selection.to > selection.from && this.#editable) this.format("cut");
          break;
        case "paste": {
          if (!selection || !this.#editable) break;
          // The rich form too, so a Paste command keeps the formatting a
          // Copy command (or the copy key) put there, as the paste key does.
          const clipboard = await readEditClipboardRich();
          if (!selectionStillCurrent()) break;
          // The same verdict the paste key gets (an empty clipboard still
          // asks, so the program can explain itself).
          const sample: RichTextPasteSample = {
            text: clipboard?.text ?? "",
            html: clipboard?.html ?? "",
            shift: false,
            command: true,
          };
          const handler = this.#pasteHandler.get();
          const verdict = handler
            ? handler(sample)
            : this.#policy.paste
              ? evaluateRichTextPastePolicy(this.#policy.paste, sample, this.#editable)
              : undefined;
          if (verdict === "cancel") break;
          let text = clipboard?.text ?? "";
          let html = clipboard?.html ?? "";
          if (typeof verdict === "object") {
            if ("insertText" in verdict) {
              text = verdict.insertText;
              html = "";
            } else html = verdict.insertHtml;
          } else if (!clipboard) break;
          const result = this.#result({
            type: "paste-text",
            range: { from: selection.from, to: selection.to },
            text,
            html,
          });
          if (result.type !== "string-task")
            throw new Error("renderer returned no rich paste receipt");
          await result.value;
          this.#reportCommandInput({ inputType: "insertFromPaste", data: text, composing: false });
          break;
        }
      }
    } catch (error) {
      console.error(`[edit-commands] ${operation} failed on the rich-text editor`, error);
    }
    textEditsChanged(this);
  }

  /** The program's input handlers (`onInput`). */
  readonly #inputHandlers: ((sample: RichTextInputSample) => void)[] = [];

  /** The program's error handlers (`onError`). */
  readonly #errorHandlers: ((error: RichTextFailure) => void)[] = [];

  /** A Cut or Paste the editor ran as a command changed the text: tell the
   *  program as the keys' edits do, so it records and saves it. The renderer
   *  reports no input for a command's write (`pasteText`, `replaceRanges`). */
  #reportCommandInput(sample: RichTextInputSample): void {
    if (this.lifecycle !== "mounted") return;
    for (const handler of this.#inputHandlers) handler(sample);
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

  /** Resolve after the editor's initial document has been admitted and presented. */
  async whenPresented(): Promise<void> {
    await this.checkpointHtml();
  }

  /** Await the accepted export snapshot, resolving live theme colors in the host. */
  async checkpointStandaloneHtml(): Promise<string> {
    const result = this.#result({ type: "checkpoint-html", standalone: true });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text checkpoint");
    return result.value;
  }

  /** Capture the accepted shared document tree for renderer-neutral export. */
  async checkpointTree(): Promise<RichTextTreeNode> {
    const result = this.#result({ type: "checkpoint-tree" });
    if (result.type !== "tree-task")
      throw new Error("renderer returned no rich-text tree checkpoint");
    return result.value;
  }

  /** One accepted revision for both the interoperable HTML channel and tree. */
  async checkpointDocument(): Promise<RichTextDocumentSnapshot> {
    const result = this.#result({ type: "checkpoint-document" });
    if (result.type !== "document-snapshot-task")
      throw new Error("renderer returned no rich-text document checkpoint");
    return result.value;
  }

  /** The content as HTML for collaboration; theme colours stay theme colours. */
  getHtml(): string {
    // Before it is mounted, what setHtml gave it (the renderer loads it then).
    if (this.lifecycle !== "mounted") return this.state.content.richTextHtml ?? "";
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

  /**
   * Await direct tree admission and presentation.
   *
   * @wren-ts-only An admitted document tree is a recursive worker data structure; Wren loads
   * Page content through HTML until its value format can represent that tree.
   */
  async loadTree(root: RichTextTreeNode): Promise<string> {
    const result = this.#result({ type: "load-tree", root });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text load");
    return result.value;
  }

  /** Await remote document admission without resetting an equivalent baseline. */
  async receiveHtml(html: string): Promise<string> {
    const result = this.#result({ type: "receive-html", html });
    if (result.type !== "string-task") throw new Error("renderer returned no rich-text receipt");
    return result.value;
  }

  /**
   * Receive a document made from `over`, this editor's HTML then, and what others changed in it.
   * Answers with the editor's HTML now, or with null when the user has typed since or is composing
   * text: nothing changed then, and the content has to be made anew from what is here.
   *
   * @wren-ts-only The content may be a document tree, a recursive worker data structure Wren's value
   * format cannot represent yet; Wren receives a changed document whole, through receiveHtml.
   */
  async receiveOver(content: RichTextReceipt, over: string): Promise<string | null> {
    const result = this.#result({ type: "receive-over", content, over });
    if (result.type !== "nullable-string-task")
      throw new Error("renderer returned no rich-text receipt");
    return result.value;
  }

  /**
   * The document for changes to be made in: with the number of its tree and the selection in it.
   *
   * @wren-ts-only It goes with applyChange, whose changes hold parts of a document tree Wren's
   * value format cannot represent yet.
   */
  async checkpointState(): Promise<RichTextState> {
    const result = this.#result({ type: "checkpoint-document" });
    if (result.type !== "document-snapshot-task")
      throw new Error("renderer returned no rich-text document checkpoint");
    return result.value;
  }

  /**
   * Make what others changed in the paragraphs it is in: all of it, or nothing. The rest of the
   * document, the selection and a text that is being composed elsewhere stay as they are. Answers
   * with the document now, or with null when it is no longer the tree the change is for, or when
   * the change reaches a paragraph that text is being composed in. A change no document can hold
   * is refused with an error. The editor's own undo history starts again (see historyOwner).
   *
   * @wren-ts-only The edits hold parts of a document tree, a recursive worker data structure
   * Wren's value format cannot represent yet; Wren receives a changed document whole, through
   * receiveHtml.
   */
  async applyChange(change: RichTextChange): Promise<RichTextState | null> {
    const result = this.#result({ type: "apply-change", change });
    if (result.type !== "nullable-state-task")
      throw new Error("renderer returned no rich-text change");
    return result.value;
  }

  /** Undo or redo one accepted edit and await its presentation. */
  async historyAction(action: "undo" | "redo"): Promise<string> {
    const result = this.#result({ type: "history-action", action });
    if (result.type !== "string-task")
      throw new Error("renderer returned no rich-text history receipt");
    const html = await result.value;
    if (!this.#historyOwner) return html;
    // The editor has handed it on by now.
    await this.#historyActs;
    return this.checkpointHtml();
  }

  #historyOwner: RichTextHistoryOwner | null = null;
  #hearsHistory = false;
  /** Done when every Undo and Redo handed on so far is. */
  #historyActs: Promise<void> = Promise.resolve();

  /**
   * Leaves Undo and Redo, by key and by command, to `owner`, and answers history() from it; null
   * gives them back to the editor. A document that others change too needs one: their changes start
   * the editor's own history again.
   *
   * @wren-ts-only The editor asks an owner for its steps at any time, also while a key is handled;
   * a script's blocks run on the program's own thread and answer too late.
   */
  historyOwner(owner: RichTextHistoryOwner | null): this {
    // Another one does not wait for what this one was asked.
    if (owner !== this.#historyOwner) this.#historyActs = Promise.resolve();
    this.#historyOwner = owner;
    if (owner) {
      if (!this.#hearsHistory) {
        this.#hearsHistory = true;
        this.onRichTextHistoryEvent((event) => {
          this.#historyActs = this.#act(event.action, event.step, this.#historyActs);
        });
      }
      owner.onChange(() => {
        if (this.#historyOwner === owner) textEditsChanged(this);
      });
    }
    this.control({ undoExecutor: owner ? "program" : "editor" });
    textEditsChanged(this);
    return this;
  }

  /** Has the owner of now do `action` after what it was asked before. */
  async #act(
    action: "undo" | "redo",
    step: RichTextHistoryStep | undefined,
    before: Promise<void>,
  ): Promise<void> {
    const owner = this.#historyOwner;
    await before;
    if (!owner || this.#historyOwner !== owner) return;
    try {
      await owner.act(action, step);
      if (this.lifecycle === "mounted") this.#write({ type: "reveal-caret" });
    } catch (error) {
      for (const handler of this.#errorHandlers) handler(richTextFailure(error));
    }
    textEditsChanged(this);
  }

  /** Null identifies the legacy browser owner, which does not expose its stack. */
  history(): RichTextHistory | null {
    if (this.#historyOwner) return this.#historyOwner.history();
    const result = this.#result({ type: "read-history" });
    if (result.type !== "history") throw new Error("renderer returned no rich-text history");
    return result.value;
  }

  /** Replaces the content with HTML. Before the editor is on
   *  screen (a form's Load), it is kept and loaded when the editor is. */
  setHtml(html: string): this {
    if (this.lifecycle !== "mounted")
      return this.content({ richTextProfile: this.#profile, richTextHtml: html });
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
    // Off screen there is no text yet (a designer reads it to outline the
    // control): the renderer holds the document.
    if (this.lifecycle !== "mounted") return "";
    return this.#string({ type: "read-offset-text" });
  }

  /** The content's text, without formatting. */
  plainText(): string {
    return this.#string({ type: "read-plain-text" });
  }

  /** How many characters the text has (the positions a range counts in). */
  length(): number {
    const result = this.#result({ type: "read-length" });
    if (result.type !== "number") throw new Error("renderer returned no rich-text length");
    return result.value;
  }

  /** The selection now, or null when the editor has none. */
  selection(): RichTextSelection | null {
    const result = this.#result({ type: "read-selection" });
    if (result.type !== "selection") throw new Error("renderer returned no rich-text selection");
    return result.value;
  }

  /** Selects a range of the text. */
  select(selection: RichTextRange): this {
    return this.#write({ type: "set-selection", selection });
  }

  /** The selected text. */
  selectedText(): string {
    return this.#string({ type: "read-selected-text" });
  }

  /** Applies a formatting command to the selection (`bold`, `justifyCenter`, `formatBlock` with `h1`, `fontSize` with a size…). */
  format(command: RichTextFormatCommand, value?: string): this {
    return this.#write({ type: "format", command, ...(value === undefined ? {} : { value }) });
  }

  /** Colour the selection. Pass `colorPaint(color)`: a theme colour or a
   *  light/dark pair stays live in the document, following the accent and
   *  the mode; a fixed colour is stored as itself. */
  textColor(color: ThemeColor): this {
    return this.#write({ type: "text-color", color });
  }

  /** Which of `commands` are on at the selection, and its block style (`P`, `H1`…). */
  formatState(commands: readonly RichTextFormatCommand[]): RichTextFormatState {
    const result = this.#result({ type: "read-format-state", commands });
    if (result.type !== "format-state") throw new Error("renderer returned no format state");
    return result.value;
  }

  /** Insert inline HTML at the selection (or over `at`) and await presentation. */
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

  /**
   * The text position at a point in the editor, in pixels from its left and
   * top edges (a drop's place, as `onDrop` reports it), or null when the
   * point is not over its text.
   *
   * @example
   * ```wren
   * import "gui/content" for RichTextEditor
   * var page = RichTextEditor.new("word-processor")
   * page.onDrop {|e| System.print(page.offsetAt(e.x, e.y)) }
   * ```
   */
  offsetAt(x: number, y: number): number | null {
    const result = this.#result({ type: "read-offset-at", x, y });
    if (result.type !== "offset") throw new Error("renderer returned no rich-text offset");
    return result.value;
  }

  /** The link at a text position, or null. */
  linkAt(at: number): RichTextLinkInfo | null {
    const result = this.#result({ type: "read-link", at });
    if (result.type !== "link") throw new Error("renderer returned no rich-text link");
    return result.value;
  }

  /** Link a range to an address (null unlinks it), optionally replacing its text. */
  async setLink(range: RichTextRange, href: string | null, text?: string): Promise<string> {
    const result = this.#result({
      type: "set-link",
      range,
      href,
      ...(text === undefined ? {} : { text }),
    });
    if (result.type !== "string-task") throw new Error("renderer returned no rich link receipt");
    return result.value;
  }

  /** Marks ranges (a find's matches), one of them as the current. */
  setHighlights(ranges: readonly RichTextRange[], activeIndex: number): this {
    return this.#write({ type: "set-highlights", ranges, activeIndex });
  }

  /** Removes the marks `setHighlights` made. */
  clearHighlights(): this {
    return this.#write({ type: "clear-highlights" });
  }

  /** Scrolls a marked range into view and makes it the current. */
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

  /** Replaces a range with plain text. */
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

  /** The embed that is selected, or null. */
  selectedEmbed(): RichTextEmbedInfo | null {
    const result = this.#result({ type: "read-selected-embed" });
    if (result.type !== "embed") throw new Error("renderer returned no selected embed");
    return result.value;
  }

  /** Where an embed is on screen, or null when it is gone. */
  embedRect(embedId: string): Rect | null {
    const result = this.#result({ type: "read-embed-rect", embedId });
    if (result.type !== "rect") throw new Error("renderer returned no embed rectangle");
    return result.value;
  }

  /** How an embed sits: floated left or right, or inline in the text. */
  embedLayout(embedId: string): "left" | "right" | "inline" {
    const value = this.#string({ type: "read-embed-layout", embedId });
    if (value !== "left" && value !== "right" && value !== "inline") {
      throw new Error("renderer returned an invalid embed layout");
    }
    return value;
  }

  /** An embed's stored text or style (a FancyText's), or null. */
  embedAttr(embedId: string, name: "data-text" | "data-style"): string | null {
    const result = this.#result({ type: "read-embed-attribute", embedId, name });
    if (result.type !== "nullable-string") {
      throw new Error("renderer returned no embed attribute");
    }
    return result.value;
  }

  /** Replace an embed, returning its new id or null when the original is gone. */
  async replaceEmbed(embedId: string, html: string): Promise<string | null> {
    const result = this.#result({ type: "replace-embed", embedId, html });
    if (result.type !== "nullable-string-task")
      throw new Error("renderer returned no embed receipt");
    return result.value;
  }

  /** Delete an embed and await the resulting document. */
  async removeEmbed(embedId: string): Promise<string> {
    const result = this.#result({ type: "remove-embed", embedId });
    if (result.type !== "string-task")
      throw new Error("renderer returned no object deletion receipt");
    return result.value;
  }

  /** Selects an embed (null: none). */
  setEmbedSelected(embedId: string | null): this {
    return this.#write({ type: "select-embed", embedId });
  }

  /** Float an embed left or right, or put it inline, then await presentation. */
  async setEmbedLayout(embedId: string, layout: "left" | "right" | "inline"): Promise<string> {
    const result = this.#result({ type: "set-embed-layout", embedId, layout });
    if (result.type !== "string-task")
      throw new Error("renderer returned no object layout receipt");
    return result.value;
  }

  #editable = true;
  #policy: RichTextDeclaredPolicy = {};
  #urlPolicyWired = false;
  #customUrlPolicySet = false;
  #pastePolicyWired = false;

  /** The program's paste policy (`onPaste`): the Paste command asks it too, so
   *  a menu row, the palette and the paste key share one rule. */
  readonly #pasteHandler = new HandlerSlot<
    | ((sample: RichTextPasteSample) => RichTextPasteVerdict)
    | ((sample: RichTextPasteSample) => void)
  >();

  #updatePolicy(patch: Partial<RichTextDeclaredPolicy>): void {
    this.#policy = { ...this.#policy, ...patch };
    setRichTextDeclaredPolicy(this, this.#policy);
  }

  /** Allow links whose URL scheme is in `schemes` (lowercase scheme names).
   *  Evaluated synchronously by the host without blocking on the program's
   *  thread. */
  allowedLinkSchemes(schemes: readonly string[]): this {
    const normalized = normalizeSchemes(schemes);
    this.#updatePolicy({ allowedLinkSchemes: normalized });
    if (normalized.length > 0 && !this.#urlPolicyWired) {
      this.#urlPolicyWired = true;
      this.onRichTextUrlPolicyEvent((event) => {
        if (this.#customUrlPolicySet) return;
        const allowed = this.#policy.allowedLinkSchemes ?? [];
        return {
          type: "rich-text-url-policy",
          allowed: evaluateRichTextSchemes(allowed, event.href),
        };
      });
    }
    return this;
  }

  /** The custom link schemes allowed by `allowedLinkSchemes`. */
  getAllowedLinkSchemes(): readonly string[] {
    return [...(this.#policy.allowedLinkSchemes ?? [])];
  }

  /** Schemes whose link clicks the program intercepts synchronously (preventing
   *  the editor's default navigation) and handles asynchronously in
   *  `onLinkClick`. */
  handledLinkSchemes(schemes: readonly string[]): this {
    this.#updatePolicy({ handledLinkSchemes: normalizeSchemes(schemes) });
    return this;
  }

  /** The link schemes intercepted by `handledLinkSchemes`. */
  getHandledLinkSchemes(): readonly string[] {
    return [...(this.#policy.handledLinkSchemes ?? [])];
  }

  /** Declared synchronous paste policy evaluated during keyboard paste so the
   *  host can answer without blocking on the program's thread. Pass `null` to
   *  clear it. */
  pastePolicy(policy: RichTextPastePolicy | null): this {
    const normalized: RichTextPastePolicy | undefined = policy
      ? {
          mode: policy.mode,
          ...(policy.plainTextOnShift !== undefined
            ? { plainTextOnShift: policy.plainTextOnShift }
            : {}),
          ...(policy.unwrapLinkSchemes !== undefined
            ? { unwrapLinkSchemes: normalizeSchemes(policy.unwrapLinkSchemes) }
            : {}),
          ...(policy.requireEditable !== undefined
            ? { requireEditable: policy.requireEditable }
            : {}),
        }
      : undefined;
    this.#updatePolicy({ paste: normalized });
    if (normalized && !this.#pastePolicyWired) {
      this.#pastePolicyWired = true;
      this.onRichTextPasteEvent((event) => {
        if (this.#pasteHandler.get()) return;
        const current = this.#policy.paste;
        if (!current) return;
        return {
          type: "rich-text-paste",
          verdict: evaluateRichTextPastePolicy(current, event.sample, this.#editable),
        };
      });
    }
    return this;
  }

  /** The declared paste policy (`pastePolicy`), or null when none is set. */
  getPastePolicy(): RichTextPastePolicy | null {
    const policy = this.#policy.paste;
    if (!policy) return null;
    return {
      ...policy,
      ...(policy.unwrapLinkSchemes ? { unwrapLinkSchemes: [...policy.unwrapLinkSchemes] } : {}),
    };
  }

  /** Declared synchronous keydown verdict rules evaluated on the host before
   *  relaying the key to `onKeys`. */
  keyPolicy(rules: readonly RichTextKeyPolicyRule[]): this {
    this.#updatePolicy({
      keys: rules.map((rule) => ({
        key: rule.key,
        ...(rule.when !== undefined ? { when: rule.when } : {}),
        response: rule.response,
      })),
    });
    return this;
  }

  /** The declared keydown verdict rules (`keyPolicy`). */
  getKeyPolicy(): readonly RichTextKeyPolicyRule[] {
    return (this.#policy.keys ?? []).map((rule) => ({ ...rule }));
  }

  /** Whether the text can be edited. */
  setEditable(editable: boolean): this {
    this.#editable = editable;
    textEditsChanged(this);
    this.control({ readOnly: !editable });
    if (this.lifecycle !== "mounted") return this;
    return this.#write({ type: "set-editable", editable });
  }

  /** Whether the text can be edited (setEditable's value). */
  isEditable(): boolean {
    return this.#editable;
  }

  /** Where the editor's page is on screen. */
  hostRect(): Rect {
    const result = this.#result({ type: "read-host-rect" });
    if (result.type !== "rect" || !result.value) {
      throw new Error("renderer returned no rich-text host rectangle");
    }
    return result.value;
  }

  /** The content as a PDF file's bytes. */
  exportPdf(): Promise<Uint8Array> {
    const result = this.#result({ type: "export-pdf" });
    if (result.type !== "bytes-task") throw new Error("renderer returned no PDF task");
    return result.value;
  }

  override focus(): this {
    return this.#write({ type: "focus" });
  }

  /**
   * The user typed or deleted: the kind of input, its text, and whether an input method is composing.
   *
   * @wren-design
   */
  onInput(
    handler: (sample: Extract<WidgetEvent, { type: "rich-text-input" }>["sample"]) => void,
  ): this {
    this.#inputHandlers.push(handler);
    return this.onRichTextInputEvent((event) => {
      handler(event.sample);
    });
  }

  /** Failed host input retains the original rejection value. */
  onError(handler: (error: RichTextFailure) => void): this {
    this.#errorHandlers.push(handler);
    return this.onRichTextErrorEvent((event) => {
      handler(richTextFailure(event.error));
    });
  }

  /**
   * A paste is about to happen: the handler answers what to insert instead, or nothing for the
   * default.
   *
   * @wren-ts-only The paste verdict must be answered while the browser's paste is still
   * happening; a script's block runs on the program's own thread and answers too late.
   */
  onPaste(
    handler:
      | ((sample: RichTextPasteSample) => RichTextPasteVerdict)
      | ((sample: RichTextPasteSample) => void),
  ): this {
    this.#pasteHandler.set(handler);
    return this.onRichTextPasteEvent((event) => ({
      type: "rich-text-paste",
      verdict: handler(event.sample) ?? "default",
    }));
  }

  /**
   * The selection changed.
   *
   * @wren-design
   */
  onSelectionChange(handler: (selection: RichTextSelection | null) => void): this {
    return this.onRichTextSelectionEvent((event) => {
      handler(event.selection);
    });
  }

  /** Show the program's own menu for a right-click (or the menu key) in the
   *  editor; the browser's native menu is suppressed while a handler is set.
   *  Open it with `openContextMenu(request.x, request.y, …)`. */
  onContextMenu(handler: (request: RichTextContextMenuRequest) => void): this {
    return this.onRichTextContextMenuEvent((event) => {
      this.#editSelection.set(event.sample.selection);
      handler(contextMenuRequest(event.sample, this.measure()));
      return { type: "consume" };
    });
  }

  /**
   * A link was clicked: true when the handler took it, false to let the editor follow it.
   *
   * @wren-ts-only Whether the click was handled must be answered before the editor follows the
   * link; a script's block answers too late.
   */
  onLinkClick(handler: (href: string) => boolean): this {
    return this.onRichTextLinkEvent((event) =>
      handler(event.href) ? { type: "consume" } : { type: "ignored" },
    );
  }

  /**
   * An embed was clicked or double-clicked (null: a click outside every embed).
   *
   * @wren-design
   */
  onEmbedClick(handler: (embed: RichTextEmbedClick | null) => void): this {
    return this.onRichTextEmbedEvent((event) => {
      handler(event.embed);
    });
  }

  /** The selected embed moved or resized: its id and where it is now (null: none selected). */
  onEmbedGeometry(handler: (geometry: RichTextEmbedGeometry | null) => void): this {
    return this.onRichTextEmbedGeometryEvent((event) => {
      handler(event.geometry);
    });
  }

  /**
   * Whether a link the editor would otherwise refuse is allowed (true: keep it).
   *
   * @wren-ts-only The editor asks whether a link is allowed while it is still inserting it; a
   * script's block answers too late.
   */
  onCustomLinkPolicy(handler: (href: string) => boolean): this {
    this.#customUrlPolicySet = true;
    return this.onRichTextUrlPolicyEvent((event) => ({
      type: "rich-text-url-policy",
      allowed: handler(event.href),
    }));
  }

  /** A key went down in the editor. */
  onKeys(
    handler:
      | ((event: RichTextKeyEvent) => WidgetEventResponse)
      | ((event: RichTextKeyEvent) => void),
  ): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down") return;
      return handler(event);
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
