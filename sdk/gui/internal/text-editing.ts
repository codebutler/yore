import { EditorIndentationTask } from "./editor-indentation-task.ts";
import { debugFlag } from "../../platform/perf-debug.ts";
import { EditorBidiTask } from "./editor-bidi-task.ts";
import { prepareBidiNavigation } from "./editor-bidi-navigation.ts";
import { EditingNavigationCancelled } from "../../platform/renderer/editing-contract.ts";
import type { EditorIndentation } from "./editor-indentation-contract.ts";
import { editorLineDestination } from "./editor-navigation.ts";
import {
  editorClipboardChord,
  editorKey,
  editorPrimaryModifier,
} from "../../platform/renderer/editor-key.ts";
import { selectEditorOccurrences } from "./editor-occurrences.ts";
import { editorLineOperation } from "./editor-line-operations.ts";
import { editorCommentEdits } from "./editor-comments.ts";
import { editorColumn, editorRectangle } from "./editor-rectangle.ts";
import {
  beginEditingProtocol,
  acceptEditingObservation,
  createEditingSessionId,
  createMountedLifetime,
  endEditingProtocol,
  createReplacementRequestId,
  queueEditingReplacement,
  acceptEditingReplacementAck,
  sameEditingSelection,
  type EditingReplacementAck,
  type EditingReplacementRequest,
  type EditingProtocolState,
  type EditingSelection,
} from "./editing-session-contract.ts";
import type {
  EditingRequest,
  EditingClipboardRequest,
  EditingPresentation,
  EditingInput,
  EditingPointerRun,
} from "../../platform/renderer/editing-contract.ts";
import {
  resolveCodeEditorEdits,
  type CodeEditorResult,
  type CodeEditorAction,
} from "../../platform/renderer/code-editor-contract.ts";
import { EditingBuffer, LinesTooLong, type EditingBufferCarry } from "./editing-buffer.ts";
import { EditorFolds } from "./editor-folds.ts";
import { EditorLineMarkers } from "./editor-line-markers.ts";
import { editorCompletion, type EditorCompletion } from "./editor-completion.ts";
import { EditorCompletionEdits } from "./editor-completion-edits.ts";
import { EditorSyntaxSession } from "./editor-syntax-session.ts";
import type {
  CodeEditorLanguage,
  CodeEditorState,
} from "../../platform/renderer/code-editor-contract.ts";
import { EditorAnnotations, projectEditingOffset } from "./editor-annotations.ts";
import {
  createCodeEditorCollaborationBinding,
  type CodeEditorCollaborationBinding,
} from "../../platform/code-editor-collaboration.ts";
import { EditorSearch } from "./editor-search.ts";
import { expressionAt } from "../../platform/renderer/code-editor-expression.ts";

type EditingConstraints = {
  /** Text not to be read, as a password: none of it can be copied, and nothing
   *  brings back what was there before. */
  secret?: boolean;
  singleLine?: boolean;
  maxLength?: number;
  code?: boolean;
  language?: CodeEditorLanguage;
  codeState?: CodeEditorState;
  /** The host lays every line out whole: an edit that leaves lines too long
   *  for that is refused. */
  wholeLines?: boolean;
};

type SyntaxCommand =
  | "line-comment"
  | "block-comment"
  | "parent"
  | "bracket"
  | "left"
  | "right"
  | "select-left"
  | "select-right";
const isSyntaxEdit = (command: SyntaxCommand) =>
  command === "line-comment" || command === "block-comment";

function editingProtocolEnded(state: EditingProtocolState): boolean {
  return state.ended;
}

function requiredDragAnchor(anchor: number | null): number {
  if (anchor === null) throw new Error("Pointer drag has no anchor");
  return anchor;
}

function syntaxCommandFor(input: EditingInput): SyntaxCommand | null {
  if (input.type !== "key") return null;
  const { key, modifiers: m } = editorKey(input.key, input.modifiers, input.platform);
  const primary = editorPrimaryModifier(m, input.platform);
  const syntaxArrow =
    input.platform === "mac" ? m.ctrl && !m.alt && !m.meta : m.alt && !m.ctrl && !m.meta;
  if (syntaxArrow && (key === "ArrowLeft" || key === "ArrowRight"))
    return key === "ArrowLeft"
      ? m.shift
        ? "select-left"
        : "left"
      : m.shift
        ? "select-right"
        : "right";
  if (primary && key === "/") return "line-comment";
  if (m.alt && m.shift && !m.ctrl && !m.meta && key.toLowerCase() === "a") return "block-comment";
  if (primary && !m.alt && !m.shift && key.toLowerCase() === "i") return "parent";
  if (primary && m.shift && !m.alt && (key === "\\" || key === "|")) return "bracket";
  return null;
}

function syntaxCommandDebug(phase: string, detail: Record<string, unknown>): void {
  if (debugFlag("yore.editor.inputDebug"))
    console.debug("[editor/syntax-command]", phase, JSON.stringify(detail));
}

export function editingPosition(text: string, offset: number): { line: number; col: number } {
  const before = text.slice(0, offset);
  return {
    line: before.split("\n").length,
    col: offset - before.lastIndexOf("\n"),
  };
}

/** What a text session offers the standard Edit commands (`editState`). */
export interface TextEditState {
  /** Every selection's text, joined by line breaks ("" for carets only). */
  readonly selected: string;
  /** The document's length. */
  readonly length: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

/** A session's state that outlives a move of its editor (`carry`/`adopt`). */
export interface TextEditingCarry {
  readonly buffer: EditingBufferCarry;
  readonly bookmarks: readonly number[];
}

/** Where a place in `before` is in `after`: it stays beside the text it was
 *  beside, in what the two begin and end with alike, and is never inside a
 *  character of `after` (two emoji may begin alike). */
function across(
  before: string,
  after: string,
  graphemes: Intl.Segmenter,
): (offset: number) => number {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const grown = after.length - before.length;
  const beside = (offset: number) => {
    if (offset <= head) return offset;
    if (offset >= before.length - tail) return offset + grown;
    return Math.min(offset, after.length - tail);
  };
  let segments: Intl.Segments | null = null;
  return (offset) => {
    const at = beside(offset);
    const [left, right] = [after.charCodeAt(at - 1), after.charCodeAt(at)];
    // (Below the first combining mark only a line's end is two units long.)
    const isEdge = left < 0x300 && right < 0x300 && !(left === 13 && right === 10);
    if (at <= 0 || at >= after.length || isEdge) return at;
    segments ??= graphemes.segment(after);
    return segments.containing(at)?.index ?? at;
  };
}

/** A mounted executor for the toolkit's plain-text contract. Native preedit
 * never enters document history or autosave. All offsets are UTF-16, while
 * movement/deletion use grapheme boundaries (including CRLF and ZWJ emoji). */
export class TextEditingSession {
  #tabFocusMode = false;

  /** Session-local focus policy; retained across blur and document replacement. */
  get tabFocusMode(): boolean {
    return this.#tabFocusMode;
  }
  #protocol: EditingProtocolState;
  #replacementIdentity: EditingReplacementRequest["request"] | null = null;
  readonly #buffer: EditingBuffer;
  readonly #syntax: EditorSyntaxSession;
  readonly #completionEdits = new EditorCompletionEdits();
  readonly #search: EditorSearch;
  readonly #retire: ((promise: Promise<void>) => void) | undefined;
  #indentTask: EditorIndentationTask | null = null;
  #bidiTask: EditorBidiTask | null = null;
  #preparedNavigation: {
    revision: number;
    replacement: EditingReplacementRequest["request"] | null;
    right: boolean;
    extend: boolean;
    ranges: readonly EditingSelection[];
  } | null = null;
  #pendingIndent: {
    document: string;
    language: CodeEditorLanguage;
    revision: number;
    primary: number;
    result?: EditorIndentation;
    failure?: { error: unknown };
  } | null = null;
  #pendingFind: {
    document: string;
    revision: number;
    anchor: number;
    focus: number;
    forward: boolean;
    retainCurrent: boolean;
  } | null = null;
  #pendingSyntaxCommands: {
    document: string;
    revision: number;
    language: CodeEditorLanguage;
    commands: SyntaxCommand[];
  } | null = null;
  readonly #folds = new EditorFolds();
  readonly #lineMarkers = new EditorLineMarkers();
  #completion: EditorCompletion | null = null;
  #hover: (NonNullable<EditingPresentation["hover"]> & { offset: number }) | null = null;
  #searchFocusRevision = 0;
  #lineOpen = false;
  #lineText = "";
  #lineRevision = 0;
  readonly #annotations = new EditorAnnotations();
  #decorationSource: {
    text: string;
    annotations: number;
    composition: string;
    language: CodeEditorLanguage;
    syntaxRevision: number;
  } | null = null;
  #decorations: ReturnType<EditorAnnotations["present"]> = {
    ranges: [],
    hints: [],
    signature: null,
  };
  #collaboration: CodeEditorCollaborationBinding | null = null;
  #collaborationCommand = false;
  #focused = false;
  #constraints: EditingConstraints = {};
  readonly #remote: (input: EditingInput) => void;
  readonly #presence: () => void;
  get #document(): string {
    return this.#buffer.document;
  }
  get #selection(): EditingSelection {
    return this.#buffer.selection;
  }
  #preedit: { text: string; start: number; length: number } | null = null;
  #label: string | null = null;
  #preferredColumn: number | null = null;
  #revealOffset: number | null = null;
  #executionReveal: { revision: number; offset: number } | null = null;
  #executionRevealRevision = 0;
  #revealRevision = 0;
  #diagnosticHoverOffset: number | null = null;
  #preferredVisualX: readonly number[] | null = null;
  #dragAnchor: number | null = null;
  #dragRectangle = false;
  #dragColumn = 0;
  #dragBase: readonly EditingSelection[] = [];
  #dragUnit: "character" | "word" | "line" = "character";
  #dragExtent = { from: 0, to: 0 };
  #bookmarks = new Set<number>();
  #autoClosers = new Map<number, string>();
  #dismissedSignature: CodeEditorState["signatureHelp"] | undefined;
  readonly #graphemes = new Intl.Segmenter(undefined, {
    granularity: "grapheme",
  });
  readonly #words = new Intl.Segmenter(undefined, { granularity: "word" });
  #graphemeSegments: Intl.Segments | null = null;
  #wordSegments: Intl.Segments | null = null;

  constructor(
    text: string,
    remote?: (input: EditingInput) => void,
    presence: () => void = () => {},
    retire?: (promise: Promise<void>) => void,
  ) {
    this.#remote =
      remote ??
      ((input) => {
        this.apply({ input }, false, this.#constraints);
      });
    this.#presence = presence;
    this.#retire = retire;
    this.#syntax = new EditorSyntaxSession(
      retire
        ? {
            retire,
            changed: () => {
              this.#remote({ type: "syntax-ready" });
              this.#presence();
            },
          }
        : undefined,
    );
    this.#search = new EditorSearch(
      retire
        ? {
            retire,
            changed: () => {
              this.#remote({ type: "search-ready" });
              this.#presence();
            },
          }
        : undefined,
    );
    this.#buffer = new EditingBuffer(text);
    let mappedSource = text;
    this.#buffer.onMap = (map) => {
      this.#preparedNavigation = null;
      this.#bidiTask?.cancel(new EditingNavigationCancelled("Navigation document changed"));
      this.#graphemeSegments = null;
      this.#wordSegments = null;
      if (this.#dragAnchor !== null) {
        this.#dragAnchor = map(this.#dragAnchor);
        this.#dragExtent = {
          from: map(this.#dragExtent.from),
          to: map(this.#dragExtent.to),
        };
        this.#dragBase = this.#dragBase.map((range) => ({
          anchor: map(range.anchor),
          focus: map(range.focus),
        }));
      }
      this.#lineMarkers.map(map);
      this.#completionEdits.map(map);
      if (this.#executionReveal)
        this.#executionReveal = {
          ...this.#executionReveal,
          offset: map(this.#executionReveal.offset),
        };
      this.#folds.map(map);
      this.#annotations.map(map);
      const document = this.#document;
      this.#syntax.map(map, mappedSource, document);
      mappedSource = document;
      this.#autoClosers = new Map(
        [...this.#autoClosers].flatMap(([offset, character]) => {
          const at = map(offset);
          return map(offset + 1) > at && document[at] === character
            ? [[at, character] as const]
            : [];
        }),
      );
      this.#bookmarks = new Set(
        [...this.#bookmarks].map((offset) => {
          const at = map(offset);
          return at === 0 ? 0 : document.lastIndexOf("\n", at - 1) + 1;
        }),
      );
    };
    this.#protocol = beginEditingProtocol(createEditingSessionId(createMountedLifetime()), {
      text,
      selection: this.#selection,
      composing: null,
      revision: 0,
    });
  }

  /** What a session over the same document after a move takes over
   *  (`adopt`): the undo history, the selection and the bookmarks. */
  carry(): TextEditingCarry {
    return { buffer: this.#buffer.carry(), bookmarks: [...this.#bookmarks] };
  }

  /** Continue a moved editor's session: its history, selection and
   *  bookmarks, when this session holds the same document. */
  adopt(carry: TextEditingCarry): boolean {
    // A collaborative binding, made later in `apply`, clears local history.
    if (!this.#buffer.adopt(carry.buffer)) return false;
    this.#bookmarks = new Set(carry.bookmarks);
    return true;
  }

  dispose(): void {
    this.#preparedNavigation = null;
    this.#bidiTask?.cancel(new EditingNavigationCancelled("Editing session disposed"));
    if (this.#bidiTask) {
      const retire = this.#retire;
      if (!retire) throw new Error("Bidi task has no retirement owner");
      retire(this.#bidiTask.dispose());
    }
    this.#graphemeSegments = null;
    this.#wordSegments = null;
    this.#pendingSyntaxCommands = null;
    this.#syntax.dispose();
    this.#search.dispose();
    this.#pendingIndent = null;
    if (this.#indentTask) {
      const retire = this.#retire;
      if (!retire) throw new Error("Indentation task has no retirement owner");
      retire(this.#indentTask.dispose());
    }
    this.#closeLine();
    this.#buffer.onMap = null;
    this.#bookmarks.clear();
    this.#protocol = endEditingProtocol(this.#protocol);
    this.#collaboration?.dispose();
    this.#collaboration = null;
    this.#buffer.onChange = null;
  }

  #range(): [number, number] {
    return [
      Math.min(this.#selection.anchor, this.#selection.focus),
      Math.max(this.#selection.anchor, this.#selection.focus),
    ];
  }

  /** Prepare without mutating the document or selection. Hosts must await this
   * before dispatching the corresponding arrow and order later input behind it.
   * Admission still happens here against the mounted session's current revision. */
  async prepareNavigation(right: boolean, extend: boolean): Promise<void> {
    if (this.#protocol.ended) throw new Error("Editing session is disposed");
    if (!this.#retire) throw new Error("Navigation requires an awaited editing owner");
    if (this.#preedit) throw new Error("Cannot prepare navigation during composition");
    this.#preparedNavigation = null;
    const revision = this.#protocol.semantic.revision;
    const replacement = this.#replacementIdentity;
    const plan = prepareBidiNavigation(this.#document, this.#buffer.selections, right, extend);
    this.#bidiTask ??= new EditorBidiTask();
    const result = await this.#bidiTask.run(plan.request);
    if (
      editingProtocolEnded(this.#protocol) ||
      this.#protocol.semantic.revision !== revision ||
      this.#replacementIdentity !== replacement
    )
      throw new EditingNavigationCancelled("Navigation snapshot changed");
    this.#preparedNavigation = {
      revision,
      replacement,
      right,
      extend,
      ranges: plan.resolve(result),
    };
  }

  /** Complete logical-line run bounds for host geometry; no selection is applied. */
  async pointerRuns(offset: number): Promise<readonly EditingPointerRun[]> {
    if (this.#protocol.ended) throw new Error("Editing session is disposed");
    if (!this.#retire) throw new Error("Pointer preparation requires an awaited editing owner");
    if (!Number.isInteger(offset) || offset < 0 || offset > this.#document.length)
      throw new Error("Invalid pointer offset");
    const document = this.#document;
    const replacement = this.#replacementIdentity;
    const line = this.#buffer.positionAt(offset).line;
    const from = this.#buffer.offsetAt(line, 1);
    const to = this.#buffer.offsetAt(line, Number.MAX_SAFE_INTEGER);
    this.#bidiTask ??= new EditorBidiTask();
    const result = await this.#bidiTask.run({
      lines: [{ text: document.slice(from, to) }],
      carets: [],
      right: true,
      runsForLine: 0,
    });
    if (
      editingProtocolEnded(this.#protocol) ||
      document !== this.#document ||
      replacement !== this.#replacementIdentity
    )
      throw new EditingNavigationCancelled("Pointer document changed");
    return result.map((range) => {
      if (range === null) throw new Error("Bidi worker returned an incomplete pointer run");
      if (!range.bidi) throw new Error("Bidi worker returned a pointer run without levels");
      return {
        from: from + range.anchor,
        to: from + range.focus,
        level: range.bidi.level,
      };
    });
  }
  #select(anchor: number, focus = anchor): void {
    this.#folds.reveal([anchor, focus]);
    this.#buffer.select([{ anchor, focus }]);
    this.#preferredColumn = null;
  }
  /** The name of a change the program makes: the one it gave (once), or `label`.
   *  What the user does has a name of its own. */
  #named(label: string): string {
    const given = this.#label;
    this.#label = null;
    return given ?? label;
  }
  #replace(text: string, label: string, typing = false): void {
    this.#buffer.replace(text, label, typing && !this.#preedit);
    this.#preedit = null;
    this.#preferredColumn = null;
  }
  #indentSelection(language: CodeEditorLanguage, revision: number): void {
    if (language === null || language === "wren") return;
    if (!this.#retire) throw new Error("Indentation requires an awaited editing owner");
    this.#indentTask ??= new EditorIndentationTask();
    const pending = (this.#pendingIndent = {
      document: this.#document,
      language,
      revision,
      primary: this.#buffer.primarySelection,
      result: undefined as EditorIndentation | undefined,
      failure: undefined as { error: unknown } | undefined,
    });
    const settled = this.#indentTask.run(this.#document, language, this.#buffer.selections).then(
      (result) => {
        if (this.#pendingIndent !== pending || this.#protocol.ended) return;
        pending.result = result;
        this.#remote({ type: "indent-ready" });
      },
      (error: unknown) => {
        if (this.#pendingIndent !== pending || this.#protocol.ended) return;
        pending.failure = { error };
        this.#remote({ type: "indent-ready" });
      },
    );
    this.#retire(settled);
  }

  #indent(outdent: boolean): void {
    const document = this.#document;
    const starts = new Set<number>();
    for (const range of this.#buffer.selections) {
      const from = Math.min(range.anchor, range.focus);
      const to = Math.max(range.anchor, range.focus);
      let start = from === 0 ? 0 : document.lastIndexOf("\n", from - 1) + 1;
      do {
        starts.add(start);
        const end = document.indexOf("\n", start);
        if (end < 0) break;
        start = end + 1;
      } while (start < to);
    }
    const edits = [...starts]
      .map((from) => {
        const remove = outdent ? (/^(?:\t| {1,2})/.exec(document.slice(from))?.[0].length ?? 0) : 0;
        return { from, to: from + remove, text: outdent ? "" : "  " };
      })
      .filter((edit) => edit.from !== edit.to || edit.text);
    // Indent maps both selection ends after inserted prefixes, including an
    // empty caret at column 1. Default transaction mapping associates empty
    // carets before insertions, which would leave subsequent typing unindented.
    const prefixes = [...starts].sort((a, b) => a - b);
    const map = (offset: number) => {
      let low = 0,
        high = prefixes.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const prefix = prefixes[middle];
        if (prefix !== undefined && prefix <= offset) low = middle + 1;
        else high = middle;
      }
      return offset + low * 2;
    };
    this.#buffer.edit(
      edits,
      outdent ? "Outdent" : "Indent",
      outdent
        ? undefined
        : {
            ranges: this.#buffer.selections.map((range) => ({
              anchor: map(range.anchor),
              focus: map(range.focus),
            })),
            primary: this.#buffer.primarySelection,
          },
    );
    this.#preferredColumn = null;
  }
  #boundary(at: number, direction: -1 | 1, word = false): number {
    const segments = this.#segments(word);
    let cursor = direction < 0 ? at - 1 : at;
    while (cursor >= 0 && cursor < this.#document.length) {
      const segment = segments.containing(cursor);
      if (!segment) break;
      const boundary = direction < 0 ? segment.index : segment.index + segment.segment.length;
      if (!word || segment.isWordLike) return boundary;
      cursor = direction < 0 ? boundary - 1 : boundary;
    }
    return direction < 0 ? 0 : this.#document.length;
  }

  #segments(word: boolean): Intl.Segments {
    // Segmenter may copy its input. Share one view across all carets and
    // successive movements; buffer mapping retires both views on every edit.
    return word
      ? (this.#wordSegments ??= this.#words.segment(this.#document))
      : (this.#graphemeSegments ??= this.#graphemes.segment(this.#document));
  }

  #typeDelimiter(character: string, language: CodeEditorLanguage): boolean {
    if (character.length !== 1 || !"()[]{}\"'`".includes(character)) return false;
    const pairs: Record<string, string> = {
      "(": ")",
      "[": "]",
      "{": "}",
      '"': '"',
      "'": "'",
      "`": "`",
    };
    const document = this.#document;
    const created: boolean[] = [];
    this.#buffer.transformSelections((range) => {
      const from = Math.min(range.anchor, range.focus),
        to = Math.max(range.anchor, range.focus);
      if (from === to && this.#autoClosers.get(from) === character) {
        this.#autoClosers.delete(from);
        created.push(false);
        return { selection: { anchor: from + 1, focus: from + 1 } };
      }
      const close = pairs[character];
      const quote = "\"'`".includes(character);
      const pair =
        !!close &&
        (from !== to ||
          (!this.#syntax.literalAt(document, language, from) &&
            (!document[to] || /[\s)\]}:;,]/.test(document[to])) &&
            (!quote || !/[\p{L}\p{N}_$\\]/u.test(document[from - 1] ?? ""))));
      created.push(pair);
      if (!pair)
        return {
          edit: { from, to, text: character },
          selection: { anchor: from + 1, focus: from + 1 },
        };
      return {
        edit: { from, to, text: character + document.slice(from, to) + close },
        selection: { anchor: range.anchor + 1, focus: range.focus + 1 },
      };
    }, "Typing");
    this.#buffer.selections.forEach((range, index) => {
      const pair = pairs[character];
      if (created[index] && pair !== undefined)
        this.#autoClosers.set(Math.max(range.anchor, range.focus), pair);
    });
    this.#preferredColumn = null;
    return true;
  }

  #constrainText(
    value: string,
    constraints: EditingConstraints,
    removed: number,
    count = 1,
  ): string {
    let text = constraints.singleLine ? value.replace(/[\r\n]/g, "") : value;
    if (constraints.maxLength !== undefined) {
      const limit = Math.max(
        0,
        Math.floor((constraints.maxLength - this.#document.length + removed) / count),
      );
      if (text.length > limit) {
        const segment = this.#graphemes.segment(text).containing(limit);
        text = text.slice(0, segment?.index ?? limit);
      }
    }
    return text;
  }

  #syntaxCommand(command: SyntaxCommand, language: CodeEditorLanguage): "pending" | "done" {
    if (isSyntaxEdit(command)) return this.#comment(command === "line-comment", language);
    this.#syntax.ranges(this.#document, language);
    if (this.#syntax.pending) return "pending";
    const ranges = this.#buffer.selections.map((range) => {
      if (command === "parent")
        return (
          this.#syntax.parentSelection(this.#document, language, range.anchor, range.focus) ?? range
        );
      if (
        command === "left" ||
        command === "right" ||
        command === "select-left" ||
        command === "select-right"
      ) {
        const direction = command === "left" || command === "select-left" ? -1 : 1;
        const focus =
          this.#syntax.move(this.#document, language, range.focus, direction) ?? range.focus;
        return { anchor: command.startsWith("select-") ? range.anchor : focus, focus };
      }
      const pair = this.#syntax.brackets(this.#document, language, range.focus, true);
      if (pair.length !== 2 || !pair.every((bracket) => bracket.matched)) return range;
      const first = pair[0];
      const second = pair[1];
      if (!first || !second) return range;
      const focus = second.offset + (first.offset === range.focus ? 1 : 0);
      return { anchor: focus, focus };
    });
    this.#buffer.select(ranges, this.#buffer.primarySelection, "keyboard");
    this.#preferredColumn = null;
    this.#preferredVisualX = null;
    return "done";
  }

  #comment(byLine: boolean, language: CodeEditorLanguage): "pending" | "done" {
    const edits = editorCommentEdits(this.#document, this.#buffer.selections, byLine, (offset) =>
      this.#syntax.commentAt(this.#document, language, offset),
    );
    if (this.#syntax.pending && language !== "wren") return "pending";
    if (edits?.length) {
      // Line-comment insertion keeps a caret at the indentation edge
      // after the new prefix, so subsequent typing stays commented.
      const linePrefixes = edits.every((edit) => edit.from === edit.to && edit.text === "// ");
      const map = (offset: number) => {
        let low = 0,
          high = edits.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          const edit = edits[middle];
          if (edit && edit.from <= offset) low = middle + 1;
          else high = middle;
        }
        return offset + low * 3;
      };
      this.#buffer.edit(
        edits,
        "Toggle comment",
        linePrefixes
          ? {
              ranges: this.#buffer.selections.map((range) => ({
                anchor: map(range.anchor),
                focus: map(range.focus),
              })),
              primary: this.#buffer.primarySelection,
            }
          : undefined,
      );
    }

    this.#preferredColumn = null;
    this.#preferredVisualX = null;
    return "done";
  }

  #pointerExtent(offset: number, unit: "character" | "word" | "line") {
    const at = Math.max(0, Math.min(this.#document.length, offset));
    if (unit === "line") {
      const from = at === 0 ? 0 : this.#document.lastIndexOf("\n", at - 1) + 1;
      const end = this.#document.indexOf("\n", at);
      return { from, to: end < 0 ? this.#document.length : end + 1 };
    }
    if (unit === "word") {
      const segment = this.#segments(true).containing(Math.min(at, this.#document.length - 1));
      if (segment)
        return {
          from: segment.index,
          to: segment.index + segment.segment.length,
        };
    }
    return { from: at, to: at };
  }

  /** Programmatic document projection preserves history and cancels preedit;
   * equality is an echo, not another user edit. */
  synchronize(text: string): void {
    if (this.#protocol.ended) throw new Error("Editing session ended");
    if (text === this.#document) return;
    const at = across(this.#document, text, this.#graphemes);
    this.apply(
      {
        input: {
          type: "replacement",
          request: {
            type: "editing-replacement-request",
            session: this.#protocol.session,
            request: createReplacementRequestId(),
            baseRevision: this.#protocol.semantic.revision,
            text,
            selection: {
              anchor: at(this.#selection.anchor),
              focus: at(this.#selection.focus),
            },
            composition: "cancel",
            undo: "preserve",
          },
        },
      },
      false,
      this.#constraints,
    );
  }

  apply(
    request: EditingRequest,
    readOnly = false,
    constraints: EditingConstraints = {},
  ): EditingPresentation {
    const { input } = request;
    // A document the program sets is its own to check.
    this.#buffer.limitLines =
      !!constraints.wholeLines &&
      input.type !== "replacement" &&
      !(input.type === "command" && input.action.type === "set-document");
    const { document, selections, primarySelection } = this.#buffer;
    try {
      return this.#apply(request, readOnly, constraints);
    } catch (error) {
      if (!(error instanceof LinesTooLong)) throw error;
      this.#preedit = null;
      this.#label = null;
      this.#pendingSyntaxCommands = null;
      this.#buffer.select(selections, primarySelection);
      const read = this.#apply(
        { session: request.session, input: { type: "read" } },
        readOnly,
        constraints,
      );
      // Of several commands that waited, an earlier one may have made its edit.
      const changed = read.document !== document;
      return { ...read, changed, userEdit: changed, linesTooLong: true };
    }
  }

  #apply(
    request: EditingRequest,
    readOnly: boolean,
    constraints: EditingConstraints,
  ): EditingPresentation {
    if (this.#protocol.ended || (request.session && request.session !== this.#protocol.session))
      throw new Error("Editing input targets an inactive mounted session");
    const previous = this.#protocol.semantic;
    const previousSelections = this.#buffer.selections;
    const previousPrimary = this.#buffer.primarySelection;
    const before = this.#document;
    const previousHover = JSON.stringify(this.#hover);
    const completionWasOpen = this.#completion !== null;
    this.#completionEdits.update(this.#document, constraints.codeState?.completions);
    if (
      this.#completion &&
      (this.#constraints.codeState?.completions !== constraints.codeState?.completions ||
        this.#constraints.codeState?.contextCompletions !==
          constraints.codeState?.contextCompletions)
    ) {
      const selected = this.#completion.options[this.#completion.selected];
      if (!selected) {
        this.#completion = null;
      } else {
        const selectedName = selected.name;
        const refreshed = editorCompletion(
          this.#document,
          this.#selection.focus,
          constraints.codeState?.completions,
          true,
          constraints.codeState?.contextCompletions,
        );
        this.#completion = refreshed
          ? {
              ...refreshed,
              selected: Math.max(
                0,
                refreshed.options.findIndex((option) => option.name === selectedName),
              ),
            }
          : null;
      }
    }
    const oldContext = this.#constraints.codeState?.contextCompletions;
    const context = constraints.codeState?.contextCompletions;
    if (
      !this.#completion &&
      this.#focused &&
      !readOnly &&
      context &&
      (oldContext?.line !== context.line || oldContext.col !== context.col)
    ) {
      this.#completion = editorCompletion(
        this.#document,
        this.#selection.focus,
        constraints.codeState?.completions,
        false,
        context,
      );
    }
    const executionChanged =
      this.#constraints.codeState?.executionLine !== constraints.codeState?.executionLine;
    // Also of one that is shown from now on: what it was is no less secret.
    if (constraints.secret || this.#constraints.secret) this.#buffer.clearHistory();
    this.#constraints = constraints;
    this.#annotations.update(this.#document, constraints.codeState);
    this.#folds.update(this.#document, constraints.codeState?.foldRanges);
    this.#lineMarkers.update(this.#document, constraints.codeState);
    if (executionChanged) {
      const marker = this.#lineMarkers.markers.find((marker) => marker.kind === "execution");
      this.#executionReveal = marker
        ? { revision: ++this.#executionRevealRevision, offset: marker.from }
        : null;
      if (marker) this.#folds.reveal([marker.from]);
    }
    const previousBreakpoints = this.#lineMarkers.breakpointLines(this.#document);
    const collaborationId = constraints.codeState?.collaboration ?? null;
    if (collaborationId !== (this.#collaboration?.id ?? null)) {
      this.#pendingSyntaxCommands = null;
      this.#collaboration?.dispose();
      this.#collaboration = null;
      this.#buffer.onChange = null;
      this.#buffer.collaborative = false;
      this.#buffer.clearHistory();
      if (collaborationId) {
        const binding = createCodeEditorCollaborationBinding(
          collaborationId,
          (edits) => {
            if (this.#collaborationCommand) this.#buffer.remote(edits);
            else this.#remote({ type: "remote", edits });
          },
          this.#presence,
        );
        this.#collaboration = binding;
        this.#buffer.remote([{ from: 0, to: this.#document.length, text: binding.document }]);
        this.#buffer.collaborative = true;
        this.#buffer.onChange = (edits) => {
          binding.edit(edits);
        };
      }
    }
    let input = request.input;
    if (
      constraints.code &&
      input.type === "key" &&
      !this.#preedit &&
      input.key.toLowerCase() === "g" &&
      input.modifiers.alt &&
      !input.modifiers.shift &&
      editorPrimaryModifier(input.modifiers, input.platform)
    )
      input = { type: "go-to-line", action: "open" };
    if (input.type === "pointer" && input.phase === "down") this.#closeLine();
    if (!["read", "copy", "search-ready", "syntax-ready"].includes(input.type))
      this.#pendingFind = null;
    const syntaxCommand = constraints.code && !this.#preedit ? syntaxCommandFor(input) : null;
    const readingCommand =
      input.type === "command" &&
      (input.action.type.startsWith("read-") ||
        ["can-undo", "can-redo", "count-bookmarks"].includes(input.action.type));
    if (
      this.#pendingIndent &&
      (readOnly ||
        !constraints.code ||
        this.#pendingIndent.document !== this.#document ||
        this.#pendingIndent.revision !== previous.revision ||
        this.#pendingIndent.language !==
          (constraints.language ?? constraints.codeState?.language ?? null) ||
        (!readingCommand &&
          !["indent-ready", "read", "copy", "hover", "search-ready", "syntax-ready"].includes(
            input.type,
          )))
    ) {
      this.#pendingIndent = null;
      this.#indentTask?.cancel(new DOMException("Indentation superseded", "AbortError"));
    }
    if (
      this.#pendingSyntaxCommands &&
      ((readOnly && this.#pendingSyntaxCommands.commands.some(isSyntaxEdit)) ||
        !constraints.code ||
        this.#pendingSyntaxCommands.document !== this.#document ||
        this.#pendingSyntaxCommands.revision !== previous.revision ||
        this.#pendingSyntaxCommands.language !==
          (constraints.language ?? constraints.codeState?.language ?? null) ||
        (syntaxCommand === null &&
          !readingCommand &&
          !["read", "copy", "hover", "syntax-ready", "search-ready"].includes(input.type)))
    ) {
      syntaxCommandDebug("cancel", {
        input: input.type,
        action: input.type === "command" ? input.action.type : undefined,
        readOnly,
        code: constraints.code,
        sameDocument: this.#pendingSyntaxCommands.document === this.#document,
        revision: previous.revision,
        expectedRevision: this.#pendingSyntaxCommands.revision,
        language: constraints.language,
        expectedLanguage: this.#pendingSyntaxCommands.language,
      });
      this.#pendingSyntaxCommands = null;
    }
    let refreshPendingSyntaxCommands = false;
    let revealOffset: number | null = null;
    if (!["read", "copy", "key"].includes(input.type)) this.#preferredVisualX = null;
    let result: CodeEditorResult | null = null;
    let intent: EditingPresentation["intent"] = null;
    let clipboard: EditingClipboardRequest | null = null;
    let handled = true;
    let userEdit = true;
    let replacementApplied: EditingReplacementRequest | null = null;
    let replacementAcknowledgment: EditingReplacementAck | null = null;
    switch (input.type) {
      case "hover": {
        this.#hover = null;
        this.#diagnosticHoverOffset = this.#preedit ? null : input.offset;
        if (constraints.codeState?.dataTips && input.offset !== null && !this.#preedit) {
          const at = Math.max(0, Math.min(this.#document.length, input.offset));
          const start = at === 0 ? 0 : this.#document.lastIndexOf("\n", at - 1) + 1;
          const end = this.#document.indexOf("\n", start);
          const line = this.#document.slice(start, end < 0 ? undefined : end);
          const span = expressionAt(line, at - start);
          if (span)
            this.#hover = {
              expression: line.slice(span.start, span.end),
              line: this.#buffer.positionAt(at).line,
              col: span.start + 1,
              offset: start + span.start,
            };
        }
        break;
      }
      case "data-tip-link": {
        const tip = constraints.codeState?.dataTip;
        if (tip?.link && this.#hover?.line === tip.line && this.#hover.col === tip.col)
          intent = { type: "data-tip-link", line: tip.line, col: tip.col };
        else handled = false;
        break;
      }
      case "gutter": {
        if (this.#preedit) {
          handled = false;
          break;
        }
        const line = this.#buffer.positionAt(
          Math.max(0, Math.min(this.#document.length, input.offset)),
        ).line;
        if (input.kind === "breakpoint" && constraints.codeState?.breakpoints != null)
          intent = { type: "breakpoint", line };
        else if (
          input.kind === "action" &&
          this.#lineMarkers.markers.some(
            (marker) =>
              marker.kind === "action" && this.#buffer.positionAt(marker.from).line === line,
          )
        )
          intent = { type: "action", line, bounds: input.bounds };
        else if (
          input.kind === "test" &&
          constraints.codeState?.testMarks?.some((mark) => mark.line === line)
        )
          intent = { type: "test", line, bounds: input.bounds };
        else handled = false;
        break;
      }
      case "accept-inlay": {
        const hint = this.#annotations
          .present([], null)
          .hints.find(
            (candidate) =>
              candidate.offset === input.hint.offset &&
              candidate.label === input.hint.label &&
              candidate.insert === input.hint.insert,
          );
        if (readOnly || this.#preedit || input.document !== this.#document || !hint?.insert) {
          handled = false;
          break;
        }
        const caret = hint.offset + hint.insert.length;
        this.#buffer.edit(
          [{ from: hint.offset, to: hint.offset, text: hint.insert }],
          "Insert type annotation",
          { anchor: caret, focus: caret },
        );
        break;
      }
      case "fold":
        if (this.#preedit) handled = false;
        else this.#folds.toggle(input.from);
        break;
      case "completion":
        if (input.action === "close") this.#completion = null;
        else if (this.#completion) {
          if (
            input.index !== undefined &&
            Number.isInteger(input.index) &&
            input.index >= 0 &&
            input.index < this.#completion.options.length
          )
            this.#completion = { ...this.#completion, selected: input.index };
          if (input.action === "accept" && !readOnly) this.#acceptCompletion();
        }
        break;
      case "syntax-ready": {
        userEdit = false;
        const pending = this.#pendingSyntaxCommands;
        if (pending) {
          syntaxCommandDebug("ready", {
            commands: pending.commands.length,
            revision: previous.revision,
          });
          while (pending.commands.length) {
            const command = pending.commands[0];
            if (!command || this.#syntaxCommand(command, pending.language) === "pending") break;
            pending.commands.shift();
          }
          userEdit = this.#document !== before;
          if (pending.commands.length) refreshPendingSyntaxCommands = true;
          else this.#pendingSyntaxCommands = null;
        }
        break;
      }
      case "search-ready": {
        userEdit = false;
        const pending = this.#pendingFind;
        this.#pendingFind = null;
        if (
          pending &&
          pending.document === this.#document &&
          pending.revision === this.#search.revision &&
          pending.anchor === this.#selection.anchor &&
          pending.focus === this.#selection.focus
        ) {
          this.#find(pending.forward, pending.retainCurrent);
          this.#revealRevision++;
        }
        break;
      }
      case "indent-ready": {
        userEdit = false;
        const pending = this.#pendingIndent;
        this.#pendingIndent = null;
        if (pending?.failure) throw pending.failure.error;
        if (pending?.result) {
          this.#buffer.edit(pending.result.edits, "Indent", {
            ranges: pending.result.selections,
            primary: pending.primary,
          });
          userEdit = pending.result.edits.length > 0;
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
          this.#revealRevision++;
        }
        break;
      }
      case "go-to-line": {
        userEdit = false;
        if (
          input.revision !== undefined &&
          (!this.#lineOpen || input.revision !== this.#lineRevision)
        ) {
          handled = false;
          break;
        }
        if (input.action === "open") this.#openLine();
        else if (input.action === "close") this.#closeLine();
        else if (this.#lineOpen) {
          const destination = editorLineDestination(
            input.text ?? "",
            this.#buffer.positionAt(this.#selection.focus).line,
            this.#buffer.lineCount,
          );
          this.#closeLine();
          if (destination) {
            this.#select(this.#buffer.offsetAt(destination.line, destination.column + 1));
            this.#revealRevision++;
          }
        }
        break;
      }
      case "search": {
        userEdit = false;
        const operation = input.input;
        if (operation.action === "close") {
          this.#search.pause();
          this.#search.open = false;
        } else if (operation.action === "update") {
          this.#search.update(operation.query);
          if (
            operation.query.text !== undefined ||
            operation.query.caseSensitive !== undefined ||
            operation.query.regexp !== undefined ||
            operation.query.wholeWord !== undefined
          )
            this.#find(true, true);
        } else if (operation.action === "next" || operation.action === "previous")
          this.#find(operation.action === "next");
        else if (!readOnly) {
          const matches = this.#search.state(this.#document).matches;
          const [from, to] = this.#range();
          const targets =
            operation.action === "replace-all"
              ? matches
              : matches.filter((match) => match.from === from && match.to === to);
          if (targets.length) {
            this.#preedit = null;
            this.#buffer.edit(
              targets.map((match) => ({
                from: match.from,
                to: match.to,
                text: match.replacement,
              })),
              operation.action === "replace-all" ? "Replace all" : "Replace",
            );
            userEdit = true;
          }
          if (operation.action === "replace") this.#find(true);
        }
        break;
      }
      case "read":
        userEdit = false;
        break;
      case "replacement": {
        userEdit = false;
        const replacement = input.request;
        if (replacement.session !== this.#protocol.session)
          throw new Error("Editing replacement targets an inactive mounted session");
        if (replacement.baseRevision !== previous.revision) {
          replacementAcknowledgment = {
            type: "editing-replacement-rejected",
            session: replacement.session,
            request: replacement.request,
            reason: "stale-base-revision",
            currentRevision: previous.revision,
          };
          break;
        }
        this.#protocol = queueEditingReplacement(this.#protocol, replacement);
        if (this.#preedit && replacement.composition === "defer") {
          replacementAcknowledgment = {
            type: "editing-replacement-deferred",
            session: replacement.session,
            request: replacement.request,
            composingRevision: previous.revision,
          };
          this.#protocol = acceptEditingReplacementAck(this.#protocol, replacementAcknowledgment);
          break;
        }
        this.#preedit = null;
        this.#bookmarks.clear();
        this.#autoClosers.clear();
        this.#dragAnchor = null;
        this.#dragBase = [];
        // (Under the name it gave, the program may show one text after another.)
        const group = this.#label === null ? null : "replacement";
        this.#buffer.edit(
          [{ from: 0, to: this.#document.length, text: replacement.text }],
          this.#named("Edit"),
          undefined,
          group,
        );
        if (replacement.undo === "reset") {
          this.#buffer.clearHistory();
          this.#collaboration?.clearHistory();
        }
        this.#buffer.select([replacement.selection]);
        this.#closeLine();
        replacementApplied = replacement;
        break;
      }
      case "remote":
        this.#buffer.remote(input.edits);
        userEdit = false;
        break;
      case "focus":
        this.#focused = input.focused;
        if (!input.focused) {
          this.#dragAnchor = null;
          this.#dragBase = [];
          this.#preedit = null;
          this.#collaboration?.publish(null);
        }
        userEdit = false;
        break;
      case "copy":
        result = { type: "string", value: constraints.secret ? "" : this.#selectedText() };
        break;
      case "cut":
        if (!readOnly && !this.#preedit && !constraints.secret) this.#replace("", "Cut");
        break;
      case "text":
        if (!readOnly) {
          const ranges = this.#buffer.selections;
          const removed = ranges.reduce((sum, r) => sum + Math.abs(r.focus - r.anchor), 0);
          const text = this.#constrainText(input.text, constraints, removed, ranges.length);
          if (text || !input.text) {
            // A paste is its own undo step whoever reports it: a host whose
            // paste arrives as text from the platform (the browser's paste
            // event) says only `source`, and must not merge into the typing
            // before it.
            const label = input.label ?? (input.source === "paste" ? "Paste" : undefined);
            const paired =
              constraints.code &&
              !label &&
              !this.#preedit &&
              constraints.maxLength === undefined &&
              this.#typeDelimiter(
                text,
                constraints.language ?? constraints.codeState?.language ?? null,
              );
            if (!paired) this.#replace(text, label ?? "Typing", !label);
          }
        }
        break;
      case "reconcile":
        if (!readOnly && !this.#preedit && input.base === this.#document) {
          const edit = input.edit;
          const text = this.#constrainText(edit.text, constraints, edit.to - edit.from);
          if (text || !edit.text) {
            const map = (offset: number) => {
              if (offset <= edit.from) return offset;
              if (offset >= edit.from + edit.text.length)
                return offset + text.length - edit.text.length;
              const prefix = edit.text.slice(0, offset - edit.from);
              const length = constraints.singleLine
                ? prefix.replace(/[\r\n]/g, "").length
                : prefix.length;
              return edit.from + Math.min(text.length, length);
            };
            this.#buffer.edit([{ ...edit, text }], "Typing", {
              anchor: map(input.selection.anchor),
              focus: map(input.selection.focus),
            });
          }
        } else handled = false;
        break;
      case "preedit":
        this.#dragAnchor = null;
        this.#dragBase = [];
        if (!readOnly) {
          this.#folds.reveal([this.#selection.anchor, this.#selection.focus]);
          this.#preedit = input.text
            ? { text: input.text, start: input.start, length: input.length }
            : null;
        }
        break;
      case "cancel-composition":
        this.#preedit = null;
        break;
      case "select":
        this.#preedit = null;
        this.#select(input.anchor, input.focus);
        break;
      case "select-ranges":
        this.#preedit = null;
        this.#buffer.select(input.ranges, input.primary);
        break;
      case "pointer": {
        if (input.phase === "up" || input.phase === "cancel") {
          this.#dragAnchor = null;
          this.#dragBase = [];
          this.#dragRectangle = false;
          break;
        }
        if (input.phase === "context") {
          const at = input.offset;
          const inside = this.#buffer.selections.some(
            ({ anchor, focus }) =>
              anchor !== focus && at >= Math.min(anchor, focus) && at <= Math.max(anchor, focus),
          );
          if (inside) break;
          this.#preedit = null;
          this.#buffer.select([{ anchor: at, focus: at }], 0, "pointer");
          break;
        }
        if (input.phase === "move" && this.#dragAnchor === null) {
          handled = false;
          break;
        }
        this.#preedit = null;
        if (input.phase === "down") {
          this.#dragRectangle = constraints.code === true && input.rectangular === true;
          this.#dragColumn = editorColumn(this.#document, input.offset) + (input.extraColumns ?? 0);
          this.#dragBase = input.add ? this.#buffer.selections : [];
          const count = this.#dragRectangle ? 1 : Math.max(1, input.clicks ?? 1);
          this.#dragUnit = count >= 3 ? "line" : count === 2 ? "word" : "character";
          const extent = this.#pointerExtent(input.offset, this.#dragUnit);
          const anchor =
            input.extend && !this.#dragRectangle ? this.#selection.anchor : extent.from;
          const focus = input.extend && input.offset < anchor ? extent.from : extent.to;
          const range = {
            anchor,
            focus,
            ...(this.#dragUnit === "character" && !this.#dragRectangle && input.bidi
              ? { bidi: input.bidi }
              : {}),
          };
          const ranges = input.add ? [...this.#buffer.selections, range] : [range];
          this.#buffer.select(ranges, ranges.length - 1, "pointer");
          this.#dragAnchor = anchor;
          this.#dragExtent = input.extend ? { from: anchor, to: anchor } : extent;
        } else if (this.#dragRectangle) {
          const rectangle = editorRectangle(
            this.#document,
            requiredDragAnchor(this.#dragAnchor),
            input.offset,
            this.#dragColumn,
            input.extraColumns,
          );
          const primary =
            this.#dragBase.length +
            (input.offset < requiredDragAnchor(this.#dragAnchor) ? 0 : rectangle.length - 1);
          this.#buffer.select([...this.#dragBase, ...rectangle], primary, "pointer");
        } else {
          const extent = this.#pointerExtent(input.offset, this.#dragUnit);
          const before = input.offset < this.#dragExtent.from;
          const ranges = [...this.#buffer.selections];
          ranges[this.#buffer.primarySelection] =
            this.#dragUnit === "character"
              ? {
                  anchor: requiredDragAnchor(this.#dragAnchor),
                  focus: extent.to,
                  ...(input.bidi ? { bidi: input.bidi } : {}),
                }
              : {
                  anchor: before ? this.#dragExtent.to : this.#dragExtent.from,
                  focus: before ? extent.from : Math.max(this.#dragExtent.to, extent.to),
                };
          this.#buffer.select(ranges, this.#buffer.primarySelection, "pointer");
        }
        break;
      }
      case "command": {
        const command = this.#command(input.action, readOnly);
        result = command.result;
        userEdit = command.userEdit;
        break;
      }
      case "key": {
        if (this.#preedit) {
          handled = false;
          break;
        }
        // Clipboard chords are the session's, whatever else is open: the
        // projection carries the request out with its host's clipboard.
        const chord = editorClipboardChord(input.key, input.modifiers, input.platform);
        if (chord) {
          if (chord === "paste") clipboard = readOnly ? null : { action: "paste" };
          else if (chord === "copy" || !readOnly) {
            const text = constraints.secret ? "" : this.#selectedText();
            clipboard = text ? { action: chord, text } : null;
          }
          break;
        }
        const shortcut = editorKey(input.key, input.modifiers, input.platform);
        const { key, modifiers: m } = shortcut;
        const primary = editorPrimaryModifier(m, input.platform);
        const lower = key.toLowerCase();
        if (
          constraints.code &&
          lower === "m" &&
          !m.meta &&
          (input.platform === "mac" ? m.alt && m.shift && !m.ctrl : m.ctrl && !m.alt && !m.shift)
        ) {
          this.#tabFocusMode = !this.#tabFocusMode;
          break;
        }
        if (key === "Tab" && this.#tabFocusMode) {
          handled = false;
          break;
        }
        if (this.#completion && !input.modifiers.ctrl && !input.modifiers.meta && !m.alt) {
          if (key === "Escape") {
            this.#completion = null;
            break;
          }
          if (key === "Enter" || key === "Tab") {
            if (!readOnly) this.#acceptCompletion();
            break;
          }
          if (key === "ArrowUp" || key === "ArrowDown") {
            const list = this.#completion;
            this.#completion = {
              ...list,
              selected:
                (list.selected + (key === "ArrowUp" ? -1 : 1) + list.options.length) %
                list.options.length,
            };
            break;
          }
        }
        if (m.ctrl && key === " " && !readOnly) {
          this.#completion = editorCompletion(
            this.#document,
            this.#selection.focus,
            constraints.codeState?.completions,
            true,
            constraints.codeState?.contextCompletions,
          );
          break;
        }
        if (
          constraints.codeState?.commandLine &&
          input.key === key &&
          !primary &&
          !m.alt &&
          !m.shift
        ) {
          if (key === "Enter") {
            intent = { type: "submit", document: this.#document };
            break;
          }
          const selection = this.#selection;
          if (this.#buffer.selections.length === 1 && selection.anchor === selection.focus) {
            const line = this.#buffer.positionAt(selection.focus).line;
            const last = this.#buffer.positionAt(this.#document.length).line;
            if ((key === "ArrowUp" && line === 1) || (key === "ArrowDown" && line === last)) {
              intent = {
                type: "history",
                direction: key === "ArrowUp" ? "previous" : "next",
              };
              break;
            }
          }
        }
        if (
          input.platform === "mac" &&
          m.ctrl &&
          !m.meta &&
          !m.alt &&
          (lower === "o" || lower === "t")
        ) {
          if (readOnly) break;
          if (lower === "o" && constraints.singleLine) {
            handled = false;
            break;
          }
          const document = this.#document;
          this.#buffer.transformSelections(
            (range) => {
              const from = Math.min(range.anchor, range.focus),
                to = Math.max(range.anchor, range.focus);
              if (lower === "o") {
                let newline = document.indexOf("\n", from);
                if (newline < 0) newline = document.lastIndexOf("\n", from - 1);
                const text = newline > 0 && document[newline - 1] === "\r" ? "\r\n" : "\n";
                return { edit: { from, to, text }, selection: { anchor: from, focus: from } };
              }
              if (from !== to || from === 0 || to === document.length) return { selection: range };
              const start = this.#boundary(from, -1, false),
                end = this.#boundary(to, 1, false);
              return {
                edit: {
                  from: start,
                  to: end,
                  text: document.slice(from, end) + document.slice(start, from),
                },
                selection: { anchor: end, focus: end },
              };
            },
            lower === "o" ? "Split line" : "Transpose",
          );
          handled = this.#document !== document;
          this.#preferredColumn = null;
        } else if (
          constraints.code &&
          lower === "l" &&
          !m.shift &&
          !m.meta &&
          (input.platform === "mac" ? m.ctrl && !m.alt : m.alt && !m.ctrl)
        ) {
          const document = this.#document;
          const ranges: { anchor: number; focus: number }[] = [];
          let primary = 0;
          this.#buffer.selections.forEach((range, index) => {
            const from = Math.min(range.anchor, range.focus);
            let to = Math.max(range.anchor, range.focus);
            if (to > from && document[to - 1] === "\n") to--;
            const end = document.indexOf("\n", to);
            const next = {
              anchor: from === 0 ? 0 : document.lastIndexOf("\n", from - 1) + 1,
              focus: end < 0 ? document.length : end + 1,
            };
            const previous = ranges.at(-1);
            if (previous && previous.focus >= next.anchor)
              previous.focus = Math.max(previous.focus, next.focus);
            else ranges.push(next);
            if (index === this.#buffer.primarySelection) primary = ranges.length - 1;
          });
          this.#buffer.select(ranges, primary);
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
        } else if (syntaxCommand !== null) {
          if (readOnly && isSyntaxEdit(syntaxCommand)) {
            handled = false;
            break;
          }
          const language = constraints.language ?? constraints.codeState?.language ?? null;
          if (this.#pendingSyntaxCommands) this.#pendingSyntaxCommands.commands.push(syntaxCommand);
          else if (this.#syntaxCommand(syntaxCommand, language) === "pending") {
            this.#pendingSyntaxCommands = {
              document: this.#document,
              revision: previous.revision,
              language,
              commands: [syntaxCommand],
            };
            syntaxCommandDebug("queue", {
              command: syntaxCommand,
              revision: previous.revision,
              language,
            });
          } else if (isSyntaxEdit(syntaxCommand)) handled = this.#document !== before;
        } else if (primary && lower === "a") this.#select(0, this.#document.length);
        else if (primary && lower === "f") this.#command({ type: "open-search" }, readOnly);
        else if ((primary && lower === "g") || (constraints.code && key === "F3"))
          this.#find(!m.shift);
        else if (constraints.code && primary && (lower === "d" || (m.shift && lower === "l"))) {
          const result = selectEditorOccurrences(
            this.#document,
            this.#buffer.selections,
            this.#buffer.primarySelection,
            (at) => this.#buffer.wordAt(at),
            lower === "l",
          );
          if (result) {
            this.#buffer.select(result.ranges, result.primary);
            revealOffset = result.reveal ?? null;
          } else handled = lower === "d";
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
        } else if (constraints.code && primary && m.alt && !m.shift && key === "\\") {
          if (readOnly) handled = false;
          else
            this.#indentSelection(
              constraints.language ?? constraints.codeState?.language ?? null,
              previous.revision,
            );
        } else if (constraints.code && primary && (key === "[" || key === "]")) {
          if (!readOnly) this.#indent(key === "[");
        } else if (
          key === "Escape" &&
          constraints.codeState?.signatureHelp &&
          constraints.codeState.signatureHelp !== this.#dismissedSignature
        )
          this.#dismissedSignature = constraints.codeState.signatureHelp;
        else if (
          constraints.code &&
          lower === "u" &&
          (input.platform === "mac"
            ? m.meta && !m.ctrl && !m.alt
            : !m.meta && !m.shift && m.ctrl !== m.alt)
        ) {
          const direction = (input.platform === "mac" ? m.shift : m.alt) ? "redo" : "undo";
          if (!this.#buffer.replaySelection(direction))
            this.#command({ type: direction }, readOnly);
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
        } else if (primary && lower === "z")
          this.#command({ type: m.shift ? "redo" : "undo" }, readOnly);
        else if (primary && lower === "y") this.#command({ type: "redo" }, readOnly);
        else if (constraints.code && primary && m.shift && lower === "k") {
          if (readOnly) break;
          const result = editorLineOperation(
            this.#document,
            this.#buffer.selections,
            "delete",
            input.visual?.map((v) => v.cursorBelow),
          );
          this.#buffer.edit(result.edits, "Delete lines", {
            ranges: result.ranges,
            primary: this.#buffer.primarySelection,
          });
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
        } else if (
          constraints.code &&
          m.alt &&
          !primary &&
          (key === "ArrowUp" || key === "ArrowDown")
        ) {
          if (readOnly) break;
          const operation =
            `${m.shift ? "copy" : "move"}-${key === "ArrowUp" ? "up" : "down"}` as const;
          const result = editorLineOperation(this.#document, this.#buffer.selections, operation);
          if (!result.edits.length) handled = false;
          else
            this.#buffer.edit(result.edits, m.shift ? "Copy lines" : "Move lines", {
              ranges: result.ranges,
              primary: this.#buffer.primarySelection,
            });
          this.#preferredColumn = null;
          this.#preferredVisualX = null;
        } else if (key === "Escape" && constraints.code) {
          const selection = this.#selection;
          if (this.#buffer.selections.length > 1) this.#buffer.select([selection]);
          else if (selection.anchor !== selection.focus) this.#select(selection.focus);
          else handled = false;
          this.#preferredVisualX = null;
          this.#preferredColumn = null;
        } else if (
          constraints.code &&
          primary &&
          m.alt &&
          !m.shift &&
          (key === "ArrowUp" || key === "ArrowDown")
        ) {
          const down = key === "ArrowDown";
          const original = this.#buffer.selections;
          const ranges = [...original];
          const columns = new Map<number, number>();
          for (let index = 0; index < original.length; index++) {
            const range = original[index];
            if (!range) continue;
            const visual = input.visual?.[index];
            if (visual) columns.set(range.focus, visual.x);
            const position = this.#buffer.positionAt(range.focus);
            const targetLine = position.line + (down ? 1 : -1);
            const lastLine = this.#buffer.positionAt(this.#document.length).line;
            const target = visual ? (down ? visual.cursorBelow : visual.cursorAbove) : undefined;
            const offset =
              target === undefined
                ? targetLine < 1 || targetLine > lastLine
                  ? null
                  : this.#buffer.offsetAt(targetLine, this.#preferredColumn ?? position.col)
                : target;
            if (offset !== null && !ranges.some((r) => r.focus === offset)) {
              ranges.push({ anchor: offset, focus: offset });
              if (visual) columns.set(offset, visual.x);
            }
          }
          if (ranges.length === original.length) handled = false;
          else {
            this.#preferredColumn ??= this.#buffer.positionAt(this.#selection.focus).col;
            this.#buffer.select(ranges, ranges.length - 1);
            this.#preferredVisualX = input.visual
              ? this.#buffer.selections.map((r) => columns.get(r.focus) ?? 0)
              : null;
          }
        } else if (key === "Backspace" || key === "Delete") {
          if (readOnly) break;
          const pairs: Record<string, string> = {
            "(": ")",
            "[": "]",
            "{": "}",
            '"': '"',
            "'": "'",
            "`": "`",
          };
          let index = 0;
          this.#buffer.transformSelections((r) => {
            const visual = input.visual?.[index++];
            let from = Math.min(r.anchor, r.focus);
            let to = Math.max(r.anchor, r.focus);
            if (from === to) {
              const direction = key === "Backspace" ? -1 : 1;
              if (
                constraints.code &&
                input.key === key &&
                direction < 0 &&
                !m.alt &&
                !m.ctrl &&
                !m.meta &&
                pairs[this.#document.charAt(from - 1)] === this.#document.charAt(from) &&
                this.#document[from] !== undefined
              ) {
                from--;
                to++;
              } else {
                let boundary: number;
                if (m.meta || shortcut.deleteLineEnd) {
                  const position = this.#buffer.positionAt(from);
                  boundary =
                    visual && !shortcut.deleteLineEnd
                      ? direction < 0
                        ? visual.start
                        : visual.end
                      : this.#buffer.offsetAt(
                          position.line,
                          direction < 0 ? 1 : Number.MAX_SAFE_INTEGER,
                        );
                  // Some shapers report the LF position as a CRLF line end.
                  // The line terminator belongs to neither visual text row.
                  if (this.#document[boundary] === "\n" && this.#document[boundary - 1] === "\r")
                    boundary--;
                  // At a visual line boundary, delete the adjacent grapheme.
                  // This also keeps CRLF and composed characters indivisible.
                  if (boundary === from) boundary = this.#boundary(from, direction, false);
                } else boundary = this.#boundary(from, direction, m.alt || m.ctrl);
                from = Math.min(r.focus, boundary);
                to = Math.max(r.focus, boundary);
              }
            }
            return {
              edit: { from, to, text: "" },
              selection: { anchor: from, focus: from },
            };
          }, "Delete");
          this.#preferredColumn = null;
        } else if (key === "Enter" || key === "Tab") {
          if (constraints.singleLine || (key === "Tab" && constraints.code === false))
            handled = false;
          else if (!readOnly) {
            if (key === "Tab" && constraints.code) this.#indent(m.shift);
            else if (key === "Enter" && constraints.code) {
              const document = this.#document;
              this.#buffer.transformSelections((range) => {
                let at = Math.min(range.anchor, range.focus);
                let to = Math.max(range.anchor, range.focus);
                if (primary) {
                  const end = document.indexOf("\n", to);
                  at = to =
                    end < 0
                      ? document.length
                      : end > 0 && document[end - 1] === "\r"
                        ? end - 1
                        : end;
                }
                const start = at === 0 ? 0 : document.lastIndexOf("\n", at - 1) + 1;
                const prefix = document.slice(start, at);
                const indent = /^[\t ]*/.exec(prefix)?.[0] ?? "";
                let lineEnd = document.indexOf("\n", at);
                if (lineEnd < 0) lineEnd = document.lastIndexOf("\n", at - 1);
                const newline = lineEnd > 0 && document[lineEnd - 1] === "\r" ? "\r\n" : "\n";
                const opening = /([{[(])\s*$/.exec(prefix)?.[1];
                const leading = newline + indent + (opening ? "  " : "");
                const closing: Record<string, string> = {
                  "{": "}",
                  "[": "]",
                  "(": ")",
                };
                const trailing =
                  !primary && opening && document[to] === closing[opening] ? newline + indent : "";
                return {
                  edit: { from: at, to, text: leading + trailing },
                  selection: {
                    anchor: at + leading.length,
                    focus: at + leading.length,
                  },
                };
              }, "Typing");
              this.#preferredColumn = null;
            } else this.#replace(key === "Enter" ? "\n" : "\t", "Typing");
          }
        } else if (
          [
            "ArrowLeft",
            "ArrowRight",
            "ArrowUp",
            "ArrowDown",
            "Home",
            "End",
            "PageUp",
            "PageDown",
          ].includes(key)
        ) {
          const primaryIndex = this.#buffer.primarySelection;
          const prepared = this.#preparedNavigation;
          if (
            prepared &&
            (key === "ArrowLeft" || key === "ArrowRight") &&
            !m.meta &&
            !m.ctrl &&
            !m.alt &&
            prepared.revision === previous.revision &&
            prepared.replacement === this.#replacementIdentity &&
            prepared.right === (key === "ArrowRight") &&
            prepared.extend === m.shift
          ) {
            this.#buffer.select(prepared.ranges, primaryIndex, "keyboard");
            this.#preparedNavigation = null;
            this.#preferredColumn = null;
            this.#preferredVisualX = null;
            break;
          }
          let savedPreferred: number | null = null;
          const ranges = this.#buffer.selections.map((selection, index) => {
            const at = selection.focus;
            const visual = input.visual?.[index];
            const position = this.#buffer.positionAt(at);
            const start = Math.min(selection.anchor, selection.focus),
              end = Math.max(selection.anchor, selection.focus);
            let next = at;
            let preferred: number | null = null;
            if (
              key === "Home" ||
              key === "End" ||
              (m.meta && (key === "ArrowLeft" || key === "ArrowRight"))
            ) {
              const endward = key === "End" || key === "ArrowRight";
              next =
                primary && (key === "Home" || key === "End")
                  ? endward
                    ? this.#document.length
                    : 0
                  : visual && !shortcut.logicalLine
                    ? endward
                      ? visual.end
                      : visual.start
                    : this.#buffer.offsetAt(position.line, endward ? Number.MAX_SAFE_INTEGER : 1);
            } else if (key === "ArrowLeft" || key === "ArrowRight") {
              const direction = key === "ArrowLeft" ? -1 : 1;
              next =
                !m.shift && start !== end
                  ? direction < 0
                    ? start
                    : end
                  : this.#boundary(at, direction, m.alt || m.ctrl);
            } else if (key === "PageUp" || key === "PageDown") {
              next = visual ? (key === "PageUp" ? visual.pageUp : visual.pageDown) : at;
            } else {
              preferred = this.#preferredColumn ?? position.col;
              next = m.meta
                ? key === "ArrowUp"
                  ? 0
                  : this.#document.length
                : visual
                  ? key === "ArrowUp"
                    ? visual.up
                    : visual.down
                  : this.#buffer.offsetAt(position.line + (key === "ArrowUp" ? -1 : 1), preferred);
            }
            if (index === primaryIndex) savedPreferred = preferred;
            return { anchor: m.shift ? selection.anchor : next, focus: next };
          });
          this.#buffer.select(ranges, primaryIndex, "keyboard");
          this.#preferredColumn = savedPreferred;
          this.#preferredVisualX = ["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(key)
            ? (input.visual?.map((v) => v.x) ?? null)
            : null;
        } else handled = false;
        break;
      }
    }
    const changed = before !== this.#document;
    // The right button's press too: its menu opens where the tip is.
    const pressed =
      input.type === "pointer" && (input.phase === "down" || input.phase === "context");
    if (
      changed ||
      this.#preedit ||
      (input.type === "key" && handled) ||
      input.type === "select" ||
      input.type === "select-ranges" ||
      pressed ||
      (input.type === "focus" && !input.focused)
    )
      this.#diagnosticHoverOffset = null;
    if (
      changed ||
      !constraints.codeState?.dataTips ||
      this.#preedit ||
      (input.type === "key" && handled) ||
      input.type === "select" ||
      input.type === "select-ranges" ||
      pressed ||
      (input.type === "focus" && !input.focused)
    )
      this.#hover = null;
    if (
      changed ||
      (input.type === "key" && handled) ||
      input.type === "select" ||
      input.type === "select-ranges"
    )
      this.#folds.reveal(this.#buffer.selections.flatMap((range) => [range.anchor, range.focus]));
    const completionTyping =
      input.type === "text" ||
      input.type === "reconcile" ||
      (input.type === "key" && (input.key === "Backspace" || input.key === "Delete"));
    if (changed && completionTyping && !readOnly && this.#buffer.selections.length === 1) {
      this.#completion = editorCompletion(
        this.#document,
        this.#selection.focus,
        constraints.codeState?.completions,
        false,
        constraints.codeState?.contextCompletions,
      );
    } else if (
      changed ||
      ["select", "select-ranges", "pointer", "preedit", "search", "replacement", "remote"].includes(
        input.type,
      ) ||
      (input.type === "focus" && !input.focused)
    )
      this.#completion = null;
    if (
      this.#completion &&
      (readOnly ||
        (!constraints.codeState?.completions && !constraints.codeState?.contextCompletions) ||
        this.#buffer.selections.length !== 1 ||
        this.#selection.anchor !== this.#selection.focus ||
        this.#selection.focus !== this.#completion.to)
    )
      this.#completion = null;
    this.#completion = this.#completionEdits.filter(this.#completion, this.#document);
    const [start, end] = this.#range();
    const preedit = this.#preedit;
    const text = preedit
      ? this.#document.slice(0, start) + preedit.text + this.#document.slice(end)
      : this.#document;
    const state = {
      text,
      selection: preedit
        ? {
            anchor: start + Math.max(0, Math.min(preedit.text.length, preedit.start)),
            focus:
              start + Math.max(0, Math.min(preedit.text.length, preedit.start + preedit.length)),
          }
        : this.#selection,
      composing: preedit ? { start, end: start + preedit.text.length } : null,
      revision: previous.revision,
    };
    const selections = this.#buffer.selections;
    const rangesChanged =
      previousPrimary !== this.#buffer.primarySelection ||
      previousSelections.length !== selections.length ||
      selections.some((range, index) => {
        const previous = previousSelections[index];
        return !previous || !sameEditingSelection(range, previous);
      });
    const stateChanged =
      rangesChanged ||
      state.text !== previous.text ||
      !sameEditingSelection(state.selection, previous.selection) ||
      state.composing?.start !== previous.composing?.start ||
      state.composing?.end !== previous.composing?.end;
    if (stateChanged || replacementApplied) state.revision++;
    if (input.type === "syntax-ready" && stateChanged) this.#revealRevision++;
    if (refreshPendingSyntaxCommands && this.#pendingSyntaxCommands) {
      this.#pendingSyntaxCommands.document = this.#document;
      this.#pendingSyntaxCommands.revision = state.revision;
    }
    const observed = acceptEditingObservation(this.#protocol, {
      type: "editing-state-observed",
      session: this.#protocol.session,
      sequence: this.#protocol.lastSequence + 1,
      state,
      ...(replacementApplied ? { replacement: replacementApplied.request } : {}),
    });
    if (!observed.accepted) throw new Error("Shared editing produced an invalid observation");
    this.#protocol = observed.state;
    if (replacementApplied) {
      this.#replacementIdentity = replacementApplied.request;
      replacementAcknowledgment = {
        type: "editing-replacement-applied",
        session: this.#protocol.session,
        request: replacementApplied.request,
        revision: state.revision,
        sequence: this.#protocol.lastSequence,
        state,
        undo: replacementApplied.undo === "reset" ? "reset" : "preserved",
      };
      this.#protocol = acceptEditingReplacementAck(this.#protocol, replacementAcknowledgment);
    } else if (this.#protocol.pending && !this.#preedit && input.type !== "replacement") {
      replacementAcknowledgment = {
        type: "editing-replacement-rejected",
        session: this.#protocol.session,
        request: this.#protocol.pending.request,
        reason: "stale-base-revision",
        currentRevision: state.revision,
      };
      this.#protocol = acceptEditingReplacementAck(this.#protocol, replacementAcknowledgment);
    }
    const selectionChanged =
      rangesChanged || !sameEditingSelection(previous.selection, state.selection);
    if (
      changed ||
      selectionChanged ||
      input.type === "focus" ||
      input.type === "preedit" ||
      input.type === "pointer"
    )
      this.#revealOffset = revealOffset;
    const language = constraints.language ?? null;
    const projection = preedit ? { start, end, length: preedit.text.length } : null;
    const composition = JSON.stringify(projection);
    const syntax = this.#syntax.ranges(text, language);
    if (
      this.#decorationSource?.text !== text ||
      this.#decorationSource.annotations !== this.#annotations.revision ||
      this.#decorationSource.composition !== composition ||
      this.#decorationSource.language !== language ||
      this.#decorationSource.syntaxRevision !== this.#syntax.revision
    ) {
      this.#decorations = this.#annotations.present(syntax, projection);
      this.#decorationSource = {
        text,
        annotations: this.#annotations.revision,
        composition,
        language,
        syntaxRevision: this.#syntax.revision,
      };
    }
    if (this.#focused && input.type !== "read")
      this.#collaboration?.publish(this.#buffer.selections, this.#buffer.primarySelection);
    const signature = constraints.codeState?.signatureHelp;
    const dataTip = constraints.codeState?.dataTip;
    const diagnostic =
      this.#diagnosticHoverOffset === null
        ? null
        : this.#annotations.diagnosticAt(this.#diagnosticHoverOffset);
    const nextBreakpoints = this.#lineMarkers.breakpointLines(this.#document);
    const debuggerTip =
      dataTip && this.#hover && dataTip.line === this.#hover.line && dataTip.col === this.#hover.col
        ? { ...dataTip, offset: this.#hover.offset }
        : null;
    return {
      hover: this.#hover
        ? {
            expression: this.#hover.expression,
            line: this.#hover.line,
            col: this.#hover.col,
          }
        : null,
      hoverChanged: previousHover !== JSON.stringify(this.#hover),
      dataTip: diagnostic
        ? {
            ...debuggerTip,
            ...diagnostic,
            ...this.#buffer.positionAt(diagnostic.offset),
            ...(debuggerTip
              ? { detail: [debuggerTip.text, debuggerTip.detail].filter(Boolean).join("\n\n") }
              : {}),
          }
        : debuggerTip,
      diagnostics: preedit ? [] : this.#annotations.diagnostics,
      lineMarkers: this.#lineMarkers.markers.map((marker) => ({
        ...marker,
        from: projectEditingOffset(marker.from, projection),
        to: projectEditingOffset(marker.to, projection),
      })),
      movedBreakpoints:
        JSON.stringify(previousBreakpoints) === JSON.stringify(nextBreakpoints)
          ? null
          : nextBreakpoints,
      folds: this.#folds.ranges.map((fold) => ({
        ...fold,
        from: projectEditingOffset(fold.from, projection),
        to: projectEditingOffset(fold.to, projection),
      })),
      hiddenFolds: this.#folds.hidden.map((fold) => ({
        ...fold,
        from: projectEditingOffset(fold.from, projection),
        to: projectEditingOffset(fold.to, projection),
      })),
      completion: this.#completion,
      completionChanged: completionWasOpen !== (this.#completion !== null),
      intent,
      goToLine: this.#lineOpen ? { revision: this.#lineRevision, text: this.#lineText } : null,
      search: { ...this.#search.state(this.#document), focusRevision: this.#searchFocusRevision },
      session: this.#protocol.session,
      state,
      remoteSelections: (this.#collaboration?.selections() ?? []).map((range) => ({
        ...range,
        anchor: projectEditingOffset(range.anchor, projection),
        focus: projectEditingOffset(range.focus, projection),
      })),
      syntax: this.#decorations.ranges,
      syntaxPending: this.#syntax.pending,
      activeLines:
        constraints.code && !preedit
          ? [
              ...new Set(
                this.#buffer.selections
                  .filter((range) => range.anchor === range.focus)
                  .map((range) =>
                    range.focus === 0 ? 0 : text.lastIndexOf("\n", range.focus - 1) + 1,
                  ),
              ),
            ].map((from) => {
              const end = text.indexOf("\n", from);
              return {
                from,
                to: end < 0 ? text.length : end > from && text[end - 1] === "\r" ? end - 1 : end,
              };
            })
          : [],
      brackets:
        constraints.code && !preedit
          ? this.#buffer.selections.flatMap((range) =>
              range.anchor === range.focus
                ? this.#syntax.brackets(text, language, range.focus)
                : [],
            )
          : [],
      inlayHints: this.#decorations.hints,
      preferredVisualX: this.#preferredVisualX,
      revealOffset: this.#revealOffset,
      revealRevision: this.#revealRevision,
      executionReveal: this.#executionReveal,
      selections: this.#buffer.selections,
      primarySelection: this.#buffer.primarySelection,
      bookmarks: [...this.#bookmarks]
        .sort((a, b) => a - b)
        .map((offset) => projectEditingOffset(offset, projection)),
      signatureHelp:
        signature !== this.#dismissedSignature && signature?.signatures.length
          ? this.#decorations.signature
          : null,
      selectionChanged,
      document: this.#document,
      changed,
      userEdit: changed && userEdit,
      handled,
      result,
      clipboard,
      replacementIdentity: this.#replacementIdentity,
      replacementAcknowledgment,
    };
  }

  /** What the standard Edit commands offer on this session now: the selected
   *  text (what Copy takes), the document's length and the undo state. */
  editState(): TextEditState {
    return {
      selected: this.#selectedText(),
      length: this.#document.length,
      canUndo: this.#collaboration?.canUndo ?? this.#buffer.canUndo,
      canRedo: this.#collaboration?.canRedo ?? this.#buffer.canRedo,
    };
  }

  /** Every selection's text, joined by line breaks. */
  #selectedText(): string {
    return this.#buffer.selections
      .map((r) => this.#document.slice(Math.min(r.anchor, r.focus), Math.max(r.anchor, r.focus)))
      .join("\n");
  }

  #acceptCompletion(): void {
    const completion = this.#completion;
    if (!completion) return;
    const option = completion.options[completion.selected];
    if (!option) {
      this.#completion = null;
      return;
    }
    const edits = this.#completionEdits.resolve(
      option,
      this.#document,
      completion.from,
      completion.to,
    );
    if (!edits) {
      this.#completion = null;
      return;
    }
    const inserted = "apply" in option ? (option.apply ?? option.name) : option.name;
    const caret =
      completion.from +
      inserted.length +
      edits.reduce(
        (delta, edit) =>
          delta + (edit.to <= completion.from ? edit.text.length - (edit.to - edit.from) : 0),
        0,
      );
    this.#buffer.edit(
      [...edits, { from: completion.from, to: completion.to, text: inserted }],
      "Completion",
      { anchor: caret, focus: caret },
    );
    this.#completion = null;
  }

  #command(
    action: CodeEditorAction,
    readOnly: boolean,
  ): { result: CodeEditorResult | null; userEdit: boolean } {
    let result: CodeEditorResult | null = null;
    let userEdit = false;
    switch (action.type) {
      case "fold-all":
        if (!this.#preedit) this.#folds.all(true);
        break;
      case "unfold-all":
        if (!this.#preedit) this.#folds.all(false);
        break;
      case "close-completion":
        result = { type: "boolean", value: this.#completion !== null };
        this.#completion = null;
        break;
      case "open-search":
        this.#searchFocusRevision++;
        {
          this.#closeLine();
          this.#search.open = true;
          this.#search.resume();
          const [start, end] = this.#range();
          if (end > start) this.#search.update({ text: this.#document.slice(start, end) });

          break;
        }
      case "find-next":
      case "find-previous":
        if (!this.#search.state(this.#document).query.text) this.#search.open = true;
        else this.#find(action.type === "find-next");
        break;
      case "read-document":
        result = { type: "string", value: this.#document };
        break;
      case "read-expression": {
        const [from, to] = this.#range();
        const selected = this.#document.slice(from, to);
        let value = selected && !selected.includes("\n") ? selected : "";
        if (!value) {
          const at = this.#selection.focus;
          const start = at === 0 ? 0 : this.#document.lastIndexOf("\n", at - 1) + 1;
          const end = this.#document.indexOf("\n", at);
          const line = this.#document.slice(start, end < 0 ? undefined : end);
          const span = expressionAt(line, at - start);
          if (span) value = line.slice(span.start, span.end);
        }
        result = { type: "string", value };
        break;
      }
      case "read-selection":
        result = {
          type: "selection",
          value: this.#buffer.positionAt(this.#selection.focus),
        };
        break;
      case "read-selection-range": {
        const [a, b] = this.#range();
        result = {
          type: "range",
          value: {
            from: this.#buffer.positionAt(a),
            to: this.#buffer.positionAt(b),
          },
        };
        break;
      }
      case "can-undo":
        result = {
          type: "boolean",
          value: this.#collaboration?.canUndo ?? this.#buffer.canUndo,
        };
        break;
      case "can-redo":
        result = {
          type: "boolean",
          value: this.#collaboration?.canRedo ?? this.#buffer.canRedo,
        };
        break;
      case "read-history":
        result = { type: "history", value: this.#buffer.history };
        break;
      case "label-next-edit":
        this.#label = action.label;
        break;
      case "toggle-bookmark": {
        const at = this.#selection.focus;
        const start = at === 0 ? 0 : this.#document.lastIndexOf("\n", at - 1) + 1;
        if (this.#bookmarks.has(start)) this.#bookmarks.delete(start);
        else this.#bookmarks.add(start);
        break;
      }
      case "clear-bookmarks":
        this.#bookmarks.clear();
        break;
      case "count-bookmarks":
        result = { type: "number", value: this.#bookmarks.size };
        break;
      case "next-bookmark":
      case "previous-bookmark": {
        const marks = [...this.#bookmarks].sort((a, b) => a - b);
        if (!marks.length) break;
        const at = this.#selection.focus;
        const here = at === 0 ? 0 : this.#document.lastIndexOf("\n", at - 1) + 1;
        const next =
          action.type === "next-bookmark"
            ? (marks.find((mark) => mark > here) ?? marks[0])
            : (marks.reverse().find((mark) => mark < here) ?? marks[0]);
        if (next === undefined) break;
        this.#preedit = null;
        this.#select(next);
        break;
      }
      case "undo":
      case "redo": {
        if (readOnly) break;
        if (this.#collaboration) {
          this.#collaborationCommand = true;
          try {
            this.#collaboration.undo(action.type);
          } finally {
            this.#collaborationCommand = false;
          }
        } else this.#buffer.replay(action.type);
        this.#preedit = null;
        userEdit = true;
        break;
      }
      case "set-selection":
        this.#preedit = null;
        this.#select(this.#buffer.offsetAt(action.line, action.col));
        break;
      case "set-document":
        this.#closeLine();
        this.#preedit = null;
        this.#bookmarks.clear();
        this.#autoClosers.clear();
        this.#dragAnchor = null;
        this.#dragBase = [];
        this.#buffer.edit(
          [{ from: 0, to: this.#document.length, text: action.document }],
          this.#named("Edit"),
        );
        break;
      case "replace-all":
        if (!readOnly) {
          this.#select(0, this.#document.length);
          this.#replace(action.text, this.#named("Replace"));
        }
        break;
      case "insert-at-cursor":
        if (!readOnly) this.#replace(action.text, this.#named("Insert"));
        break;
      case "type-text":
        if (!readOnly) this.#replace(action.text, "Typing", true);
        userEdit = true;
        break;
      case "insert-at-end":
        if (!readOnly) {
          const end = this.#document.length;
          const prefix = end && !this.#document.endsWith("\n") ? "\n" : "";
          this.#select(end);
          this.#replace(prefix + action.text + "\n", this.#named("Insert"));
          this.#select(end + prefix.length + (action.cursorOffset ?? action.text.length));
        }
        break;
      case "append-line":
        if (!readOnly) {
          const prefix = this.#document ? "\n" : "";
          this.#select(this.#document.length);
          this.#replace(prefix + action.text, this.#named("Insert"));
        }
        break;
      case "apply-edits":
        if (!readOnly) {
          this.#buffer.edit(
            resolveCodeEditorEdits(action.edits, (line, col) => this.#buffer.offsetAt(line, col)),
            action.label ?? "Edit",
          );
          this.#preedit = null;
          userEdit = true;
        }
        break;
      default:
        throw new Error(`Shared text editing does not support ${action.type}`);
    }
    return { result, userEdit };
  }

  #find(forward: boolean, retainCurrent = false): void {
    this.#search.resume();
    if (this.#search.state(this.#document).pending) {
      this.#pendingFind = {
        document: this.#document,
        revision: this.#search.revision,
        ...this.#selection,
        forward,
        retainCurrent,
      };
      return;
    }
    const [from, to] = this.#range();
    const current = retainCurrent
      ? this.#search
          .state(this.#document)
          .matches.find((match) => match.from === from && match.to === to)
      : null;
    const match = current ?? this.#search.find(this.#document, this.#selection, forward);
    if (match) {
      this.#preedit = null;
      this.#select(match.from, match.to);
    }
  }

  #closeLine(): void {
    this.#lineOpen = false;
  }

  #openLine(): void {
    this.#search.open = false;
    this.#search.pause();
    this.#lineOpen = true;
    this.#lineText = String(this.#buffer.positionAt(this.#selection.focus).line);
    this.#lineRevision++;
  }
}
