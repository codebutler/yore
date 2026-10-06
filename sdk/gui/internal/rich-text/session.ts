import { richScriptFormatState } from "./script-state.ts";
import { richDecorationFormatState } from "./decoration-state.ts";
import type { ThemeColor } from "../../../platform/renderer/types.ts";
import {
  normalizeRichTextColor,
  richTextColorValue,
} from "../../../platform/renderer/rich-text-color-value.ts";
import { formatRichTextColor } from "./text-color.ts";
import { formatRichFontChoice } from "./font-choice.ts";
import {
  richFontChoiceValue,
  type RichFontChoice,
} from "../../../platform/renderer/rich-text-style.ts";
import { setRichLink } from "./links.ts";
import { outdentRichList } from "./list-outdent.ts";
import { indentRichList } from "./list-indent.ts";
import { createRichList, removeRichList, toggleRichList } from "./list-format.ts";
import { alignRichBlock, formatRichBlock, type RichParagraphTag } from "./block-format.ts";
import { cloneRichInlineContext, type RichSelectionFragment } from "./clipboard.ts";
import { richFontFormatState } from "./font-state.ts";
import type { RichTypingFont } from "../../../platform/renderer/rich-text-style.ts";
import { breakRichDocument } from "./break.ts";
import { deleteRichDocument } from "./deletion.ts";
import type { RichTextTreeSelection } from "../../../platform/renderer/rich-text-contract.ts";
import { richSelectionPoints, richSelectionOffsets, sameRichTreeSelection } from "./selection.ts";
import { previewRichComposition } from "./composition.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  acceptEditingObservation,
  beginEditingProtocol,
  createEditingSessionId,
  createMountedLifetime,
  endEditingProtocol,
  sameEditingSelection,
  type EditingProtocolState,
  type EditingState,
  type EditingSelection,
  type EditingSessionId,
} from "../editing-session-contract.ts";
import {
  createRichDocument,
  receiveRichDocument,
  markRichDocument,
  pasteRichDocument,
  redoRichDocument,
  replaceRichDocument,
  selectRichDocument,
  undoRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";

type ReplaceCommand = Parameters<typeof replaceRichDocument>[1];
type MarkCommand = Parameters<typeof markRichDocument>[1];
export type RichEditingCommand =
  | { readonly type: "read" }
  | {
      readonly type: "format-script";
      readonly mark: "subscript" | "superscript";
      readonly enabled?: boolean;
    }
  | {
      readonly type: "format-decoration";
      readonly mark: "underline" | "strikeThrough";
      readonly enabled?: boolean;
    }
  | { readonly type: "text-color"; readonly color: ThemeColor }
  | {
      readonly type: "typing-mark";
      readonly mark: "underline" | "strikeThrough" | "subscript" | "superscript";
      readonly enabled: boolean;
    }
  | { readonly type: "font-choice"; readonly choice: RichFontChoice }
  | ({ readonly type: "set-link" } & Parameters<typeof setRichLink>[1])
  | { readonly type: "toggle-list"; readonly kind: "UL" | "OL" }
  | { readonly type: "outdent-list" }
  | { readonly type: "indent-list" }
  | { readonly type: "remove-list" }
  | { readonly type: "create-list"; readonly kind: "UL" | "OL" }
  | { readonly type: "align-block"; readonly alignment: "left" | "center" | "right" | "justify" }
  | { readonly type: "format-block"; readonly tag: RichParagraphTag }
  | { readonly type: "receive-document"; readonly source: string }
  | { readonly type: "read-selection-fragment" }
  | { readonly type: "cut-selection" }
  | { readonly type: "paste"; readonly content: ReplaceCommand["content"] }
  | { readonly type: "typing-font"; readonly mark: "bold" | "italic"; readonly enabled?: boolean }
  | { readonly type: "format-font"; readonly mark: "bold" | "italic"; readonly enabled?: boolean }
  | { readonly type: "insert-text"; readonly text: string }
  | { readonly type: "delete"; readonly direction: -1 | 1 }
  | { readonly type: "break"; readonly kind: "paragraph" | "line" }
  | {
      readonly type: "preedit";
      readonly text: string;
      readonly start: number;
      readonly length: number;
    }
  | { readonly type: "commit-composition"; readonly text?: string }
  | { readonly type: "cancel-composition" }
  | { readonly type: "select"; readonly selection: EditingSelection }
  | { readonly type: "select-tree"; readonly selection: RichTextTreeSelection }
  | ({ readonly type: "replace" } & Omit<ReplaceCommand, "baseRevision">)
  | ({ readonly type: "mark" } & Omit<MarkCommand, "baseRevision">)
  | { readonly type: "undo" | "redo" };

/** Immediate host intentions, interpreted at the caret left by preceding input.
 * Positions and results of asynchronous work must use RichEditingRequest. */
export type RichEditingInput = Extract<
  RichEditingCommand,
  {
    type:
      | "toggle-list"
      | "outdent-list"
      | "indent-list"
      | "remove-list"
      | "create-list"
      | "align-block"
      | "format-block"
      | "format-script"
      | "format-decoration"
      | "typing-mark"
      | "text-color"
      | "font-choice"
      | "format-font"
      | "break"
      | "delete"
      | "insert-text"
      | "preedit"
      | "commit-composition"
      | "cancel-composition"
      | "undo"
      | "redo";
  }
>;

/** Commands carry the exact mounted owner and document revision that produced
 * them. Async clipboard/geometry work must retain both through its await. */
export interface RichEditingRequest {
  readonly session: EditingSessionId;
  readonly baseRevision: number;
  readonly command: RichEditingCommand;
}

/** The rich tree is authoritative. Offset text is a derived protocol projection,
 * never an independently editable flat buffer. This owner is not yet the host
 * input adapter: keyboard structural commands and host composition adapters
 * must be connected before replacing the retained browser capability. */
export class RichEditingSession {
  #document: RichDocumentState;
  #typingFont: RichTypingFont = Object.freeze({});
  #composition:
    | (ReturnType<typeof previewRichComposition> & { readonly origin: EditingState })
    | null = null;
  #protocol: EditingProtocolState;
  readonly #options: RichDocumentOptions;

  constructor(source: string, options: RichDocumentOptions) {
    this.#options = options;
    this.#document = createRichDocument(source, options);
    this.#protocol = beginEditingProtocol(createEditingSessionId(createMountedLifetime()), {
      text: buildOffsetMap(this.#document.current.root, options.offsets).text,
      selection: this.#document.current.selection,
      composing: null,
      revision: this.#document.revision,
    });
  }

  snapshot() {
    return Object.freeze({
      session: this.#protocol.session,
      sequence: this.#protocol.lastSequence,
      ended: this.#protocol.ended,
      document: this.#document,
      typingFont: this.#typingFont,
      presentation: this.#composition?.document.current ?? this.#document.current,
      state: Object.freeze({ ...this.#protocol.semantic }),
    });
  }

  input(command: RichEditingInput, readOnly = false) {
    // Validate at runtime too: an unversioned range/selection must never acquire
    // permission to apply to whatever document happens to exist when received.
    switch (command.type) {
      case "outdent-list":
      case "indent-list":
      case "toggle-list":
      case "remove-list":
      case "create-list":
      case "align-block":
      case "format-block":
      case "format-script":
      case "format-decoration":
      case "typing-mark":
      case "text-color":
      case "font-choice":
      case "format-font":
      case "break":
      case "delete":
      case "insert-text":
      case "preedit":
      case "commit-composition":
      case "cancel-composition":
      case "undo":
      case "redo":
        return this.apply(
          {
            session: this.#protocol.session,
            baseRevision: this.#protocol.semantic.revision,
            command,
          },
          readOnly,
        );
      default:
        throw new Error("Rich editing input requires a revision-bound request");
    }
  }

  apply(request: RichEditingRequest, readOnly = false) {
    if (this.#protocol.ended || request.session !== this.#protocol.session)
      throw new Error("Editing input targets an inactive mounted session");
    if (request.baseRevision !== this.#protocol.semantic.revision)
      throw new Error("Rich editing command has a stale base revision");
    const { command } = request;
    if (
      readOnly &&
      command.type !== "read" &&
      command.type !== "receive-document" &&
      command.type !== "read-selection-fragment" &&
      command.type !== "select" &&
      command.type !== "select-tree" &&
      command.type !== "cancel-composition"
    )
      throw new Error("Rich editing document is read only");
    if (
      this.#composition &&
      !["read", "preedit", "commit-composition", "cancel-composition"].includes(command.type)
    )
      throw new Error("Rich composition must finish before another editing command");
    const before = this.#document;
    const previous = this.#protocol.semantic;
    const previousTreeSelection = (this.#composition?.document.current ?? before.current)
      .treeSelection;
    let selectionFragment: RichSelectionFragment | undefined;
    let next = before;
    let typingFont = this.#typingFont;
    let composition = this.#composition;
    switch (command.type) {
      case "read":
        break;
      case "receive-document":
        next = receiveRichDocument(before, command.source, this.#options);
        if (next !== before) typingFont = Object.freeze({});
        break;
      case "read-selection-fragment": {
        const selection =
          before.current.treeSelection ??
          richSelectionPoints(before.current.root, before.current.selection, this.#options.offsets);
        const { anchor, focus } = before.current.selection;
        selectionFragment = Object.freeze({
          root: cloneRichInlineContext(before.current.root, selection, this.#options.offsets),
          offsetText: previous.text.slice(Math.min(anchor, focus), Math.max(anchor, focus)),
          revision: previous.revision,
        });
        break;
      }
      case "outdent-list":
        next = outdentRichList(before, this.#options);
        break;
      case "indent-list":
        next = indentRichList(before, this.#options);
        break;
      case "toggle-list":
        next = toggleRichList(before, command.kind, this.#options);
        break;
      case "remove-list":
        next = removeRichList(before, this.#options);
        break;
      case "create-list":
        next = createRichList(before, command.kind, this.#options);
        break;
      case "align-block":
        next = alignRichBlock(before, command.alignment, this.#options);
        break;
      case "format-block":
        next = formatRichBlock(before, command.tag, this.#options);
        break;
      case "format-script": {
        if (
          !["subscript", "superscript"].includes(command.mark) ||
          (command.enabled !== undefined && typeof command.enabled !== "boolean")
        )
          throw new Error("Invalid script command");
        let enabled = command.enabled;
        if (enabled === undefined) {
          const active = richScriptFormatState(before.current, typingFont, this.#options.offsets)[
            command.mark
          ];
          if (active === null) throw new Error("Script toggle requires resolved style context");
          enabled = !active;
        }
        const { anchor, focus } = before.current.selection;
        if (anchor === focus)
          typingFont = Object.freeze({
            ...typingFont,
            [command.mark]: enabled,
            ...(enabled
              ? { [command.mark === "subscript" ? "superscript" : "subscript"]: false }
              : {}),
          });
        else {
          next = markRichDocument(
            before,
            {
              baseRevision: before.revision,
              label: command.mark === "subscript" ? "Subscript" : "Superscript",
              mark: command.mark,
              enabled,
              range: { from: Math.min(anchor, focus), to: Math.max(anchor, focus) },
            },
            this.#options,
          );
          typingFont = Object.freeze({});
        }
        break;
      }
      case "format-decoration": {
        if (
          !["underline", "strikeThrough"].includes(command.mark) ||
          (command.enabled !== undefined && typeof command.enabled !== "boolean")
        )
          throw new Error("Invalid decoration command");
        let enabled = command.enabled;
        if (enabled === undefined) {
          const active = richDecorationFormatState(
            before.current,
            typingFont,
            this.#options.offsets,
          )[command.mark];
          if (active === null) throw new Error("Decoration toggle requires resolved style context");
          enabled = !active;
        }
        const { anchor, focus } = before.current.selection;
        if (anchor === focus)
          typingFont = Object.freeze({ ...typingFont, [command.mark]: enabled });
        else {
          next = markRichDocument(
            before,
            {
              baseRevision: before.revision,
              label: command.mark === "underline" ? "Underline" : "Strike through",
              mark: command.mark,
              enabled,
              range: { from: Math.min(anchor, focus), to: Math.max(anchor, focus) },
            },
            this.#options,
          );
          typingFont = Object.freeze({});
        }
        break;
      }
      case "typing-mark": {
        if (before.current.selection.anchor !== before.current.selection.focus)
          throw new Error("Typing mark requires a collapsed caret");
        if (
          !["underline", "strikeThrough", "subscript", "superscript"].includes(command.mark) ||
          typeof command.enabled !== "boolean"
        )
          throw new Error("Invalid typing mark command");
        typingFont = Object.freeze({
          ...typingFont,
          [command.mark]: command.enabled,
          ...(command.enabled && command.mark === "subscript" ? { superscript: false } : {}),
          ...(command.enabled && command.mark === "superscript" ? { subscript: false } : {}),
        });
        break;
      }
      case "text-color": {
        const color = normalizeRichTextColor(command.color);
        if ("token" in color && color.token === "inherit")
          throw new Error("Rich text color inheritance reset is not implemented");
        if (before.current.selection.anchor === before.current.selection.focus) {
          if (
            !typingFont.color ||
            richTextColorValue(typingFont.color) !== richTextColorValue(color)
          )
            typingFont = Object.freeze({ ...typingFont, color });
        } else {
          next = formatRichTextColor(before, color, this.#options);
          if (next !== before) typingFont = Object.freeze({});
        }
        break;
      }
      case "font-choice": {
        richFontChoiceValue(command.choice);
        if (before.current.selection.anchor === before.current.selection.focus) {
          if (
            "family" in command.choice
              ? typingFont.family !== command.choice.family
              : typingFont.size !== command.choice.size
          )
            typingFont = Object.freeze({ ...typingFont, ...command.choice });
        } else {
          next = formatRichFontChoice(before, command.choice, this.#options);
          if (next !== before) typingFont = Object.freeze({});
        }
        break;
      }
      case "format-font":
      case "typing-font": {
        const { anchor, focus } = before.current.selection;
        const collapsed = anchor === focus;
        if (command.type === "typing-font" && !collapsed)
          throw new Error("Typing font requires a collapsed caret");
        if (
          !["bold", "italic"].includes(command.mark) ||
          (command.enabled !== undefined && typeof command.enabled !== "boolean")
        )
          throw new Error("Invalid typing font command");
        let enabled = command.enabled;
        if (enabled === undefined) {
          const active = richFontFormatState(before.current, typingFont, this.#options.offsets)[
            command.mark
          ];
          if (active === null) throw new Error("Typing font toggle requires resolved font context");
          enabled = !active;
        }
        if (collapsed) typingFont = Object.freeze({ ...typingFont, [command.mark]: enabled });
        else {
          next = markRichDocument(
            before,
            {
              baseRevision: before.revision,
              label: command.mark === "bold" ? "Bold" : "Italic",
              mark: command.mark,
              enabled,
              range: { from: Math.min(anchor, focus), to: Math.max(anchor, focus) },
            },
            this.#options,
          );
          typingFont = Object.freeze({});
        }
        break;
      }
      case "preedit":
        composition = Object.freeze({
          ...previewRichComposition(
            before,
            command.text,
            command.start,
            command.length,
            this.#options,
            typingFont,
          ),
          origin: this.#composition?.origin ?? previous,
        });
        break;
      case "cancel-composition":
        composition = null;
        break;
      case "commit-composition": {
        if (!composition) throw new Error("No rich composition is active");
        const text = command.text ?? composition.text;
        next = previewRichComposition(
          before,
          text,
          text.length,
          0,
          this.#options,
          typingFont,
        ).document;
        composition = null;
        break;
      }
      case "select-tree":
        typingFont = Object.freeze({});
        next = selectRichDocument(
          before,
          before.revision,
          richSelectionOffsets(before.current.root, command.selection, this.#options.offsets),
          this.#options,
          command.selection,
        );
        break;
      case "select":
        typingFont = Object.freeze({});
        next = selectRichDocument(before, before.revision, command.selection, this.#options);
        break;
      case "break":
        next = breakRichDocument(before, command.kind, this.#options);
        break;
      case "cut-selection":
        if (before.current.selection.anchor === before.current.selection.focus) {
          const tree = before.current.treeSelection;
          if (tree && !sameRichTreeSelection(tree, { anchor: tree.anchor, focus: tree.anchor }))
            throw new Error("Cut requires a supported nonempty text selection");
          break;
        }
        next = deleteRichDocument(before, 1, this.#options, "Cut");
        typingFont = Object.freeze({});
        break;
      case "delete":
        next = deleteRichDocument(before, command.direction, this.#options);
        break;
      case "insert-text": {
        if (Object.keys(typingFont).length && command.text.length) {
          next = previewRichComposition(
            before,
            command.text,
            command.text.length,
            0,
            this.#options,
            typingFont,
            "Typing",
          ).document;
          break;
        }
        const { anchor, focus } = before.current.selection;
        next = replaceRichDocument(
          before,
          {
            baseRevision: before.revision,
            label: "Typing",
            range: { from: Math.min(anchor, focus), to: Math.max(anchor, focus) },
            ...(anchor === focus && before.current.treeSelection
              ? { caret: before.current.treeSelection.focus }
              : {}),
            content: { type: "text", text: command.text },
          },
          this.#options,
          "inserted-text",
        );
        break;
      }
      case "paste":
        next = pasteRichDocument(before, command.content, this.#options);
        if (next !== before) typingFont = Object.freeze({});
        break;
      case "replace":
        typingFont = Object.freeze({});
        next = replaceRichDocument(
          before,
          { ...command, baseRevision: before.revision },
          this.#options,
        );
        break;
      case "set-link":
        next = setRichLink(before, command, this.#options);
        if (next !== before) typingFont = Object.freeze({});
        break;
      case "mark":
        typingFont = Object.freeze({});
        next = markRichDocument(
          before,
          { ...command, baseRevision: before.revision },
          this.#options,
        );
        break;
      case "undo":
        typingFont = Object.freeze({});
        next = undoRichDocument(before, before.revision);
        break;
      case "redo":
        typingFont = Object.freeze({});
        next = redoRichDocument(before, before.revision);
        break;
      default:
        throw new Error("Unsupported rich editing command");
    }
    if (next !== before || composition !== this.#composition || typingFont !== this.#typingFont) {
      const presentation = composition?.document.current ?? next.current;
      const observed = acceptEditingObservation(this.#protocol, {
        type: "editing-state-observed",
        session: this.#protocol.session,
        sequence: this.#protocol.lastSequence + 1,
        state: {
          text: buildOffsetMap(presentation.root, this.#options.offsets).text,
          selection: presentation.selection,
          composing: composition?.range ?? null,
          revision: previous.revision + 1,
        },
      });
      if (!observed.accepted) throw new Error("Rich document projection was rejected");
      // Publish both only after policy, transaction, offset and protocol checks
      // succeed. A thrown callback leaves the previous owner snapshot intact.
      this.#document = next;
      this.#typingFont = typingFont;
      this.#composition = composition;
      this.#protocol = observed.state;
    }
    return Object.freeze({
      ...this.snapshot(),
      selectionFragment,
      documentChanged: next.current.html !== before.current.html,
      selectionChanged:
        !sameEditingSelection(this.#protocol.semantic.selection, previous.selection) ||
        !sameRichTreeSelection(
          previousTreeSelection,
          (this.#composition?.document.current ?? next.current).treeSelection,
        ),
    });
  }

  dispose(): void {
    // Retire without parsing or invoking policy callbacks. The committed
    // projection was retained when provisional input began.
    const semantic = this.#composition
      ? { ...this.#composition.origin, revision: this.#protocol.semantic.revision }
      : this.#protocol.semantic;
    this.#composition = null;
    this.#typingFont = Object.freeze({});
    this.#protocol = endEditingProtocol({ ...this.#protocol, semantic });
  }
}
