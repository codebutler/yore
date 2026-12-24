import { requiredValue as checkedInvariant } from "../../required-value.ts";
import { promiseFrom } from "../../../std/promise.ts";
import { richRenderedText } from "../rich-rendered-text.ts";
import { isEmptyRichPage } from "../rich-page-placeholder.ts";
import { preparePastedText } from "../../clipboard.ts";
import { resolveRichTreePoint } from "../rich-text-selection.ts";
import {
  armsRichTextDrag,
  pastRichTextDragThreshold,
  richTextDropCommand,
  richTextDropCopies,
  RICH_TEXT_DROP_INPUT_TYPE,
} from "../rich-text-drag.ts";
import { richReplacementRanges } from "../rich-text-replacements.ts";
import { RichTextInputReceiver } from "./rich-text-input.ts";
import { admitRichContextMenu } from "./rich-context-menu-admission.ts";
import { richTextActiveElement, richTextDebug } from "./rich-text-debug.ts";
import { SelectionFanout } from "./selection-fanout.ts";
import { richContextMenuTarget } from "../rich-context-target.ts";
import {
  RICH_TEXT_COLOR_INPUT_TYPE,
  richFormatInputType,
  richHistoryInputType,
} from "../rich-text-input-type.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import { isRichEmbed } from "../rich-text-embeds.ts";
import { richTabTarget } from "../rich-tab-target.ts";
import { EditorClicks } from "../click-sequence.ts";
import {
  richGestureSelection,
  richParagraphSelection,
  richWordSelection,
} from "../rich-text-words.ts";
import {
  buildRichTextProjection,
  normalizeRootBlockHit,
  readSelectionEndpoints,
  type ShownRichText,
} from "./rich-text-projection.ts";
import { richTextState } from "../rich-text-state.ts";
import type {
  RichTextChange,
  RichTextState,
  RichTextTreePoint,
  RichTextTreePresentation,
  RichTextTreeSelection,
} from "../rich-text-contract.ts";
import { applyRichTextColor } from "./rich-text-color.ts";
import { richTextColorAttribute } from "../rich-text-color-value.ts";
// sdk/platform/renderer/dom/rich-text.ts — the rich-text editing primitive (#627 Phase 5
// stage 2, ticket #862; design: docs/superpowers/specs/2026-08-12-627-phase5-
// text-input.md, Decisions 2/3/4).
//
// `RichTextSurface` owns ONE `contenteditable` region and everything the
// browser does natively inside it — the caret, IME composition, spellcheck,
// native undo, the clipboard, and `execCommand` formatting. Above this file
// nothing holds a `Node`, a `Range`, a `Selection` or a DOM event: content
// crosses as strings, positions cross as integer offsets into the flat text
// space `text-offsets.ts` defines, and events cross as typed value samples.
//
// It is the sibling of `text-input.ts`'s `TextField` (Decision 1 — two
// primitives, so the plain-text cases never carry the rich-text risk).
// `apps/page/` is the first consumer; Slide's per-object runs are stage 3.
//
// ── Embeds are RECOGNIZED, never re-marked (the back-compat requirement) ──
// An atomic embed is an element matching one of the caller's `EmbedRule`s —
// for Page, exactly today's `svg.fancytext, img.clipart`. The surface NEVER
// writes a marker attribute: stamping a synthetic id on load would leak into
// `getHtml()`, which is simultaneously the persisted body, the collab payload
// and the undo snapshot, so one leak rewrites the user's file and every peer's
// copy. `EmbedInfo.id` is a SESSION-SCOPED runtime identity, re-minted after
// every `setHtml`; a program must never persist or transmit it.
//
// ── Sanitizing is not optional ──
// `attachRichText` REQUIRES an `HtmlPolicy`. Every markup entry point —
// `setHtml`, `insertHtml`, `insertInline`, `replaceEmbed`, and the paste
// verdict — runs it, through the shared codec that admits a document's own
// words only (`rich-text-admission.ts`). There is no unsanitized path and
// "forgot the policy" is not expressible.
//
// ── Deviations from the design doc, called out rather than buried ──
//  * `attachRichText(host: HTMLElement, …)` takes a REAL `HTMLElement`, not the doc's
//    `hostEl: unknown`. An `unknown` parameter is an untyped hole a caller can
//    forge; `HTMLElement` is an opaque handle a program can hold and hand back but not
//    inspect. Nothing in this file's exported surface is `unknown`.
//  * The doc's single `insertHtml(html, at?, policy?)` is split in two,
//    because Page has two genuinely different insert behaviours today and the
//    phase's bar is zero behaviour change: `insertHtml` is the PASTE shape
//    (delete the range, insert, collapse after) and `insertInline` is the
//    ATOMIC-EMBED shape (`insertNodeAtRange`'s zero-width-space sandwich, used
//    by FancyText/Clipart/link insertion). Likewise `insertText` (caret,
//    through `execCommand`, undoable, fires `input`) is separate from
//    `replaceRange` (programmatic Range surgery, no `input` — what find's
//    Replace does today).
//  * `HtmlPolicy` grows `dropElement`. The doc's shape has only
//    `allowUrl(attr, url)`, which can express "strip the attribute" but not
//    "drop the whole element" — and Page REMOVES an `<img>` whose `src` is not
//    allowed clipart rather than leaving a broken image behind.
//  * `onEmbedClick` reports `null` for a click that landed outside every
//    embed. The doc's signature only carries a hit, but Page's click handler
//    must also DESELECT on a miss, and inventing a second click event for
//    "no embed" would be worse than one nullable one.
//  * `onOutsideClick` is new: `apps/page/float.ts` dismisses its popover on
//    a document-level mousedown outside the editor, walking the composed path
//    (a document `e.target` retargets to the shadow host). That listener is
//    DOM and has to live here; it is parameterized by a SELECTOR STRING (a
//    value), not by a node.
//  * `plainText()` sits alongside `getText()`. They are different on purpose:
//    `getText()` is the offset space's authority (Decision 2's traversal),
//    while `plainText()` is `innerText` — the RENDERED text, which is what
//    Page's word/character counts and its Butler awareness payload have always
//    been computed from.

import { openLink } from "../../link-opener.ts";
import { buildOffsetMap, type OffsetMap, type OffsetNode } from "../../text-offsets.ts";
import {
  keySampleFrom,
  type Dispose,
  type KeySample,
  type Rect,
  adoptMicroSheet,
  adoptElementWhenRooted,
} from "./dom.ts";
import type { CompositionSample, InputSample, TextRange, TextSelection } from "../../text-input.ts";
import type {
  RichTextFormatCommand,
  RichTextHtmlPolicy as HtmlPolicy,
  RichTextReceipt,
  RichTextTreeNode,
} from "../rich-text-contract.ts";
import { parseRichHtml } from "../rich-text-html.ts";
import type { ThemeColor } from "../types.ts";
import { cssColor } from "./css-color.ts";
import { RICH_TEXT_PAGE_BLOCKS } from "../rich-text-profiles.ts";

/** `foreColor` only takes a literal colour, so a theme colour goes in as this
 *  one and is rewritten before anyone sees the edit (see `textColor`). */
const THEME_COLOR_SENTINEL = "#fe01fd";

const LIVE_COLOR = /var\(|light-dark\(/;

// The excerpt notice lives in generated content, outside the admitted tree's
// child boundaries. Selection mapping and checkpoints therefore still refer
// exclusively to the full worker-owned document.
const CAPACITY_CSS = `
[data-yore-rich-capacity] {
  overflow-wrap: anywhere;
}
[data-yore-rich-capacity]::after {
  content: attr(data-yore-rich-capacity);
  display: block;
  padding: 6px 0;
  white-space: normal;
  overflow-wrap: anywhere;
  font-style: italic;
  opacity: .8;
}`;

export type { TextRange, TextSelection, InputSample, CompositionSample };

// ── policy + recognizer ──────────────────────────────────────────────────

export type { RichTextHtmlPolicy as HtmlPolicy } from "../rich-text-contract.ts";

/** How to recognize an atomic embed in markup the surface did not author —
 *  i.e. in every saved document. `selector` is matched with `Element.matches`;
 *  `kind` is the label handed back on `EmbedInfo`. */
export interface EmbedRule {
  readonly selector: string;
  readonly kind: string;
}

/** One atomic embed, addressed by a session-scoped runtime id. */
export interface EmbedInfo {
  readonly id: string;
  readonly kind: string;
  /** The embed's offset in `getText()`'s space (it occupies exactly one). */
  readonly from: number;
  /** Viewport-relative box, as of this read. */
  readonly rect: Rect;
}

export interface LinkInfo {
  readonly from: number;
  readonly to: number;
  readonly href: string;
  readonly text: string;
}

/** A paste, flattened off `DataTransfer` — which never crosses. `shift` is
 *  carried explicitly: `ClipboardEvent` genuinely has NO `shiftKey` (it
 *  extends `Event`, not `UIEvent`), so the surface tracks the modifier off the
 *  key events instead. Reading `(e as ClipboardEvent & {shiftKey?: boolean})
 *  .shiftKey` — which is what Page did — is always `undefined` (#880). */
export interface PasteSample {
  readonly text: string;
  readonly html: string;
  readonly shift: boolean;
}

/** What the handler wants done. Returning nothing means "default".
 *  ANY verdict other than "default" cancels the browser's own paste, so a
 *  handler can never end up with the sanitized copy AND a raw one. */
export type PasteVerdict =
  | "default"
  | "cancel"
  | { insertText: string }
  | { insertHtml: string; policy?: HtmlPolicy };

/** A copy/cut, flattened. (Specified by Decision 3; no consumer intercepts
 *  copy yet, so `onCopy` is not shipped — a capability lands with its first
 *  consumer.) */
export interface CopySample {
  readonly range: TextRange;
  readonly text: string;
  readonly html: string;
}

/** A context-menu request over the editor, flattened. The caret has already
 *  been moved to the pressed place when that fell outside the selection. */
export interface ContextMenuSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
  readonly selection: TextSelection | null;
  readonly selectedText: string;
  readonly link: LinkInfo | null;
  readonly embed: EmbedInfo | null;
  readonly editable: boolean;
}

export interface RichTextOpts {
  /** Class placed on the contenteditable element (`contentCss` styles it). */
  className: string;
  /** The content micro-sheet, adopted into the surface's containing root. */
  contentCss: string;
  /** REQUIRED — the surface's default sanitize policy. */
  policy: HtmlPolicy;
  /** REQUIRED for a surface with embeds. */
  embeds?: readonly EmbedRule[];
  /** Mirrors the `spellcheck` content attribute (Page sets "false"). */
  spellcheck?: boolean;
}

/** The class the surface wraps find matches in, and the modifier on the active
 *  one. Exported so a caller's `contentCss` can style them by name — the
 *  surface owns the paint (Decision 4: find highlighting stays span-wrapping,
 *  inside platform, because `::highlight()` cannot do `border-radius`). */
export const HIT_CLASS = "yore-rt-hit";
export const HIT_ACTIVE_CLASS = "active";
/** The class the surface puts on the SELECTED embed. */
export const EMBED_SELECTED_CLASS = "selected";

// ── implementation ───────────────────────────────────────────────────────

type SelectionRoot = Document | ShadowRoot;
// lib.dom describes a modern browser, while these paths also run on hosts
// without the newer caret/highlight APIs. Preserve feature checks at runtime.
type CaretDocument = Omit<Document, "caretPositionFromPoint" | "caretRangeFromPoint"> &
  Partial<Pick<Document, "caretPositionFromPoint" | "caretRangeFromPoint">>;

// Chromium implements ShadowRoot.getSelection() (ranges scoped to the shadow);
// Safari/Firefox share document.getSelection() and expose shadow-spanning
// ranges only through Selection.getComposedRanges(). Moved down verbatim from
// js/shadow-selection.ts, which stage 7 deletes once Sheet and Slide are off it.
function rootSelection(root: SelectionRoot): Selection | null {
  const get =
    root instanceof ShadowRoot
      ? (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection
      : // oxlint-disable-next-line typescript/unbound-method -- invoked with get.call(root) below.
        root.getSelection;
  if (typeof get === "function") return get.call(root);
  return document.getSelection();
}

function liveRangeWithin(root: SelectionRoot, container: HTMLElement): Range | null {
  const sel = rootSelection(root);
  if (!sel) return null;
  if (sel.rangeCount > 0) {
    const r = sel.getRangeAt(0);
    if (container.contains(r.commonAncestorContainer)) return r.cloneRange();
  }
  if (typeof sel.getComposedRanges === "function") {
    let composed: readonly StaticRange[] | null;
    try {
      composed = sel.getComposedRanges(root instanceof ShadowRoot ? { shadowRoots: [root] } : {});
    } catch {
      composed = null;
    }
    if (composed && composed.length) {
      const sr = checkedInvariant(composed[0], "required composed[0]");
      if (container.contains(sr.startContainer)) {
        try {
          const live = document.createRange();
          live.setStart(sr.startContainer, sr.startOffset);
          live.setEnd(sr.endContainer, sr.endOffset);
          return live;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function toRect(r: DOMRect): Rect {
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

// A live DOM node satisfies `OffsetNode` structurally (nodeType/data/tagName/
// childNodes are all present with compatible types), but `Node` does not
// DECLARE the optional members, so TypeScript needs the bridge said out loud.
// The cast lives here, inside platform, exactly as the epic requires.
function asOffsetNode(n: Node): OffsetNode {
  return n as unknown as OffsetNode;
}
function asDomNode(n: OffsetNode): Node {
  return n as unknown as Node;
}

export class RichTextSurface {
  private readonly editor: HTMLElement;
  private sharedView: {
    revision: number;
    caret: Range;
    selected: Range;
    collapsed: boolean;
    projection: Awaited<ReturnType<typeof buildRichTextProjection>>;
  } | null = null;
  /** The projection the editor holds, which the next one goes on from. Null
   * before the first, and after an install that did not finish: then the next
   * one is made whole. */
  private mountedProjection: ShownRichText | null = null;
  private sharedOwned = false;
  private requireSharedInput(): RichTextInputReceiver {
    if (!this.sharedInput) throw new TypeError("Rich text input is not attached");
    return this.sharedInput;
  }
  private requireSharedOwner(): RichEditingHost {
    if (!this.sharedOwner) throw new TypeError("Rich text owner is not attached");
    return this.sharedOwner;
  }
  // Async host work can retire this surface after a prior check.
  private isDisposed(): boolean {
    return this.disposed;
  }

  private sharedInput: RichTextInputReceiver | null = null;
  private sharedOwner: RichEditingHost | null = null;
  private sharedInputHandlers = new Set<(sample: InputSample) => void>();
  /** The shared session's selection, published at each presentation: the
   *  inert projection never holds it in the browser's Selection. */
  private readonly sharedSelection = new SelectionFanout<TextSelection>();
  private sharedPasteHandlers = new Set<
    ((sample: PasteSample) => PasteVerdict) | ((sample: PasteSample) => void)
  >();
  private editable = true;
  private disposed = false;
  private readonly retiredError = new Error("Rich text surface is retired");

  private assertBrowserOwner(): void {
    if (this.isDisposed()) throw this.retiredError;
    if (this.sharedOwned) throw new Error("Rich text document commands require the shared owner");
  }

  /** Transfer editing authority before any asynchronous presentation work starts.
   * This is one-way for this mounted surface; a remount creates a new surface. */
  attachSharedOwner(): void {
    if (this.isDisposed()) throw this.retiredError;
    if (this.sharedOwned) throw new Error("Rich text shared owner is already attached");
    this.sharedOwned = true;
    this.editor.style.userSelect = "text";
    this.editor.setAttribute("contenteditable", "false");
  }

  /** Bind browser OS input to the mounted owner, without making the rich DOM
   * editable. Commands and history still belong to the mounted shared port. */
  attachSharedInput(owner: RichEditingHost, failure: (error: unknown) => void): void {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwned) throw new Error("Rich input requires a shared owner attachment");
    if (this.sharedInput) throw new Error("Rich input is already attached");
    const host = this.editor.parentElement;
    if (!host) throw new Error("Rich input requires a mounted host");
    this.sharedInput = new RichTextInputReceiver(
      host,
      this.editor,
      owner,
      failure,
      (direction, extend, granularity) =>
        owner.selectFromHost((value, signal) =>
          promiseFrom(() => {
            if (this.isDisposed()) throw this.retiredError;
            if (signal.aborted) throw signal.reason;
            if (!this.sharedView || this.sharedView.revision !== value.state.revision)
              throw new Error("Rich navigation requires the current presentation");
            const projection = this.sharedView.projection;
            const editable = this.editor.getAttribute("contenteditable");
            // Canvas mode mounts the OS receiver in document.body, outside this
            // shadow root. Selection.modify may move focus to the projection;
            // restore whichever element owned it before navigation.
            const focused = this.root.activeElement ?? this.editor.ownerDocument.activeElement;
            let touchedSelection: Selection | null = null;
            try {
              // Chromium's scoped Selection has no endpoints for the inert
              // projection. Enable its selection geometry only for this single
              // synchronous operation. No input event can run, no edit command
              // is issued, and the shared worker remains the document owner.
              this.editor.setAttribute("contenteditable", "true");
              const selection = rootSelection(this.root);
              if (!selection) throw new Error("Rich text host has no selection service");
              touchedSelection = selection;
              projection.select(selection, value.selection);
              selection.modify(extend ? "extend" : "move", direction, granularity);
              projection.releaseSelectionEcho();
              const current = rootSelection(this.root);
              if (!current) throw new Error("Rich text host has no selection service");
              const shadowRoots = this.shadowRoots();
              if (!extend) {
                const endpoints = readSelectionEndpoints(current, this.editor, shadowRoots);
                if (
                  endpoints &&
                  endpoints.anchorNode === this.editor &&
                  endpoints.focusNode === this.editor &&
                  endpoints.anchorOffset === endpoints.focusOffset
                ) {
                  const normalized = normalizeRootBlockHit(
                    this.editor,
                    endpoints.focusNode,
                    endpoints.focusOffset,
                  );
                  const point = projection.point(normalized.node, normalized.offset);
                  return { anchor: point, focus: point };
                }
              }
              const observed = projection.readSelection(current, shadowRoots);
              if (observed.type !== "selection")
                throw new Error("Rich navigation left its surface");
              return observed.selection;
            } finally {
              // Clear the temporary DOM selection from the inert projection and
              // restore the receiver's own selection: WebKit shares one Selection
              // across the DOM and form controls, so focus() alone leaves a
              // textarea unable to receive beforeinput/input after navigation.
              touchedSelection?.removeAllRanges();
              if (editable === null) this.editor.removeAttribute("contenteditable");
              else this.editor.setAttribute("contenteditable", editable);
              if (focused instanceof HTMLElement && focused.isConnected) {
                focused.focus({ preventScroll: true });
                if (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement)
                  focused.setSelectionRange(focused.selectionStart, focused.selectionEnd);
              }
            }
          }),
        ),
      (sample) => {
        for (const handler of this.sharedPasteHandlers) {
          const verdict = handler(sample) ?? "default";
          if (verdict === "default") continue;
          if (typeof verdict === "object" && "insertHtml" in verdict && verdict.policy)
            throw new Error("Shared rich paste requires the mounted document policy");
          return verdict;
        }
        return "default";
      },
      (sample) => {
        for (const handler of this.sharedInputHandlers) handler(sample);
      },
    );
    this.sharedOwner = owner;
    this.sharedInput.setEditable(this.editable);
    this.refreshSharedCaret();
    let pointer: {
      id: number;
      /** The document the gesture's points belong to. A selection-only change
       * (the first press of a double click) keeps it; an edit does not. */
      html: string;
      origin: RichTextTreeSelection;
      anchor: RichTextTreePoint;
      focus: RichTextTreePoint;
      /** A press on the selection (rich-text-drag.ts): where it began, and
       * the drop point once it has moved far enough to be a drag. */
      drag: { start: { x: number; y: number }; drop: RichTextTreePoint | null } | null;
    } | null = null;
    const hit = (event: PointerEvent): RichTextTreePoint | null => {
      const shadowRoots = this.shadowRoots();
      const doc: CaretDocument = this.editor.ownerDocument;
      // oxlint-disable-next-line typescript/no-deprecated -- Safari caret fallback; preserve native hit testing where the replacement is absent.
      if (!doc.caretPositionFromPoint && !doc.caretRangeFromPoint)
        throw new Error("Rich pointer hit testing is unavailable");
      const position = doc.caretPositionFromPoint?.(event.clientX, event.clientY, { shadowRoots });
      // oxlint-disable-next-line typescript/no-deprecated -- Safari caret fallback; preserve native hit testing where the replacement is absent.
      const range = position ? null : doc.caretRangeFromPoint?.(event.clientX, event.clientY);
      const node = position?.offsetNode ?? range?.startContainer;
      if (!node || !this.editor.contains(node)) return null;
      if (!this.sharedView) throw new Error("Rich pointer has no presentation");
      const rawOffset = position?.offset ?? range?.startOffset;
      if (rawOffset === undefined) return null;
      const normalized = normalizeRootBlockHit(this.editor, node, rawOffset, event.clientY);
      return this.sharedView.projection.point(normalized.node, normalized.offset);
    };
    const presses = new EditorClicks();
    const down = (event: PointerEvent) => {
      richTextDebug("pointer:down", {
        id: event.pointerId,
        button: event.button,
        revision: this.sharedView?.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      if (event.button !== 0 || !this.sharedView) return;
      try {
        const focus = hit(event);
        if (!focus) return;
        event.preventDefault();
        const snapshot = this.sharedSnapshot();
        // Two presses select the word under the pointer and three its
        // paragraph, the same units every renderer uses. (A pointerdown's
        // `detail` is always 0 in Chromium; the count is the shared one.)
        const clicks = presses.press(event.clientX, event.clientY, event.timeStamp);
        const unit =
          clicks === 2
            ? richWordSelection(snapshot.presentation.root, focus, isRichEmbed)
            : clicks === 3
              ? richParagraphSelection(snapshot.presentation.root, focus, isRichEmbed)
              : null;
        const origin = unit ?? {
          anchor: event.shiftKey ? snapshot.selection.anchor : focus,
          focus: event.shiftKey ? snapshot.selection.anchor : focus,
        };
        const selected = unit ?? { anchor: origin.anchor, focus };
        const overSelection = [...this.sharedView.selected.getClientRects()].some(
          (rect) =>
            event.clientX >= rect.left &&
            event.clientX < rect.right &&
            event.clientY >= rect.top &&
            event.clientY < rect.bottom,
        );
        const drag = armsRichTextDrag({
          clicks,
          shift: event.shiftKey,
          overSelection,
          editable: this.editable,
        })
          ? { start: { x: event.clientX, y: event.clientY }, drop: null }
          : null;
        pointer = {
          id: event.pointerId,
          html: snapshot.presentation.html,
          origin,
          anchor: selected.anchor,
          focus: selected.focus,
          drag,
        };
        // A press on the selection keeps it painted: it may be a drag.
        if (!drag) this.paintSharedSelection(this.sharedRange(pointer));
        this.requireSharedInput().focus(false);
      } catch (error) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Forward the original host rejection to the owner without changing identity.
        this.requireSharedInput().observeCommand(Promise.reject(error));
      }
    };
    const move = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      if (this.sharedOwner?.presented?.presentation.html !== pointer.html) return;
      try {
        const focus = hit(event);
        const drag = pointer.drag;
        if (drag) {
          const point = { x: event.clientX, y: event.clientY };
          if (focus && (drag.drop || pastRichTextDragThreshold(drag.start, point))) {
            drag.drop = focus;
            // The receiver's caret marks the drop point while it drags.
            this.requireSharedInput().presentCaret(
              this.sharedRange({ anchor: focus, focus }),
              true,
            );
          }
          return;
        }
        if (focus) Object.assign(pointer, richGestureSelection(pointer.origin, focus));
        this.paintSharedSelection(this.sharedRange(pointer));
      } catch (error) {
        pointer = null;
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Forward the original host rejection to the owner without changing identity.
        this.requireSharedInput().observeCommand(Promise.reject(error));
      }
    };
    const up = (event: PointerEvent) => {
      richTextDebug("pointer:up", {
        id: event.pointerId,
        pending: pointer?.id,
        revision: this.sharedView?.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      if (!pointer || pointer.id !== event.pointerId) return;
      const captured = pointer;
      pointer = null;
      try {
        // An OS text event can arrive while a pointer is still down (Safari
        // does this when typing begins promptly after a click). The new
        // presentation already owns the caret; the old gesture must simply
        // stop instead of turning an ordinary edit into an editor failure.
        if (this.sharedOwner?.presented?.presentation.html !== captured.html) return;
        if (captured.drag?.drop) {
          this.refreshSharedCaret();
          this.dropShared(
            captured.drag.drop,
            richTextDropCopies({ alt: event.altKey, ctrl: event.ctrlKey }),
          );
          return;
        }
        const focus = hit(event);
        const selection = focus
          ? richGestureSelection(captured.origin, focus)
          : { anchor: captured.anchor, focus: captured.focus };
        // Committed after input queued before it. If that input changes the
        // document before this turn, preserve its current selection rather
        // than applying points measured against the old presentation.
        const accepted = owner.selectFromHost((value) =>
          promiseFrom(() => {
            return value.presentation.html === captured.html ? selection : value.selection;
          }),
        );
        this.requireSharedInput().observeCommand(accepted);
        this.requireSharedInput().focus(false);
      } catch (error) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Forward the original host rejection to the owner without changing identity.
        this.requireSharedInput().observeCommand(Promise.reject(error));
      }
    };
    // Escape ends a text drag where it began; its release then does nothing.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !pointer?.drag?.drop) return;
      event.preventDefault();
      event.stopPropagation();
      pointer = null;
      this.refreshSharedCaret();
    };
    const cancel = (event: PointerEvent) => {
      if (pointer?.id === event.pointerId) {
        pointer = null;
        if (this.sharedView) {
          this.paintSharedSelection(this.sharedView.selected);
          this.refreshSharedCaret();
        }
      }
    };
    this.editor.addEventListener("pointerdown", down);
    this.editor.ownerDocument.addEventListener("pointermove", move);
    this.editor.ownerDocument.addEventListener("pointerup", up);
    this.editor.ownerDocument.addEventListener("pointercancel", cancel);
    this.editor.ownerDocument.addEventListener("keydown", escape, true);
    this.disposers.push(() => {
      this.editor.removeEventListener("pointerdown", down);
      this.editor.ownerDocument.removeEventListener("pointermove", move);
      this.editor.ownerDocument.removeEventListener("pointerup", up);
      this.editor.ownerDocument.removeEventListener("pointercancel", cancel);
      this.editor.ownerDocument.removeEventListener("keydown", escape, true);
      pointer = null;
    });
  }

  flushSharedInput(): Promise<void> {
    if (this.isDisposed()) return Promise.reject(this.retiredError);
    if (!this.sharedInput) return Promise.reject(new Error("Rich input is not attached"));
    return this.sharedInput.flush();
  }

  /** Prepare the shared owner's admitted tree in this existing surface. Native
   * browser mutation is disabled until an owned input adapter supplies input. */
  async preparePresentation(
    value: RichTextTreePresentation,
    signal: AbortSignal,
  ): Promise<() => void> {
    richTextDebug("projection:prepare", {
      revision: value.revision,
      active: richTextActiveElement(this.editor.ownerDocument),
    });
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwned) throw new Error("Rich text surface requires a shared owner attachment");
    const shown = this.mountedProjection;
    const projection = await buildRichTextProjection(this.editor.ownerDocument, value.root, {
      signal,
      ...(shown ? { shown } : {}),
    });
    if (this.isDisposed()) throw this.retiredError;
    return () => {
      richTextDebug("projection:commit-start", {
        revision: value.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      if (this.isDisposed()) throw this.retiredError;
      if (signal.aborted) throw signal.reason;
      if (this.mountedProjection !== shown)
        throw new Error("Rich projection was made over one that is gone");
      this.mountedProjection = null;
      projection.install(this.editor);
      this.mountedProjection = projection;
      this.editor.toggleAttribute("data-empty-document", isEmptyRichPage(value.root));
      richTextDebug("projection:installed", {
        revision: value.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      this.paintSharedHighlights();
      this.editor.setAttribute("contenteditable", "false");
      this.hitSpans = [];
      this.embedById.clear();
      this.embedIds = new WeakMap();
      this.clearEmbedSelection();
      // When the hidden textarea receiver owns input, paintSharedSelection and
      // presentCaret own selection/caret presentation. Calling projection.select
      // on the inert projection steals WebKit's single document Selection away
      // from the focused textarea, suppressing beforeinput/input when typing.
      if (!this.sharedInput) {
        const selection = rootSelection(this.root);
        if (!selection) throw new Error("Rich text host has no selection service");
        projection.select(selection, value.selection);
      }
      richTextDebug("projection:selected", {
        revision: value.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      const caret = projection.caret(value.selection.focus);
      const anchor = projection.caret(value.selection.anchor);
      const selected = this.editor.ownerDocument.createRange();
      const forward = anchor.compareBoundaryPoints(Range.START_TO_START, caret) <= 0;
      const start = forward ? anchor : caret,
        end = forward ? caret : anchor;
      selected.setStart(start.startContainer, start.startOffset);
      selected.setEnd(end.startContainer, end.startOffset);
      this.sharedView = {
        revision: value.revision,
        projection,
        caret,
        selected,
        collapsed:
          value.selection.anchor.offset === value.selection.focus.offset &&
          value.selection.anchor.path.length === value.selection.focus.path.length &&
          value.selection.anchor.path.every(
            (index, at) => index === value.selection.focus.path[at],
          ),
      };
      this.paintSharedSelection(selected);
      this.refreshSharedCaret(true);
      // The owner records this presentation once the commit returns, and the
      // selection is read from that record.
      queueMicrotask(() => {
        if (this.disposed || !this.sharedOwner?.presented) return;
        this.sharedSelection.publish(this.selection());
      });
      richTextDebug("projection:committed", {
        revision: value.revision,
        active: richTextActiveElement(this.editor.ownerDocument),
      });
      setTimeout(() => {
        richTextDebug("projection:next-task", {
          revision: value.revision,
          active: richTextActiveElement(this.editor.ownerDocument),
        });
      }, 0);
    };
  }

  private sharedRange(value: RichTextTreeSelection): Range {
    if (!this.sharedView) throw new Error("Rich selection has no presentation");
    const anchor = this.sharedView.projection.caret(value.anchor);
    const focus = this.sharedView.projection.caret(value.focus);
    const forward = anchor.compareBoundaryPoints(Range.START_TO_START, focus) <= 0;
    const start = forward ? anchor : focus,
      end = forward ? focus : anchor;
    const range = this.editor.ownerDocument.createRange();
    range.setStart(start.startContainer, start.startOffset);
    range.setEnd(end.startContainer, end.startOffset);
    return range;
  }

  /** Drops the selection at `point` (a text drag's release), one step. */
  private dropShared(point: RichTextTreePoint, copy: boolean): void {
    const snapshot = this.sharedSnapshot();
    const map = buildOffsetMap(snapshot.presentation.root, {
      isEmbed: (node) => isRichEmbed(node as RichTextTreeNode),
    });
    const target = map.offsetOf(
      resolveRichTreePoint(snapshot.presentation.root, point),
      point.offset,
    );
    if (target == null) return;
    const command = richTextDropCommand(snapshot.state.selection, target, copy);
    if (!command) return;
    this.requireSharedInput().observeCommand(
      this.requireSharedOwner()
        .apply({
          session: this.requireSharedOwner().session,
          baseRevision: snapshot.state.revision,
          command,
        })
        .then(() => {
          if (this.isDisposed()) throw this.retiredError;
          for (const handler of this.sharedInputHandlers)
            handler({ inputType: RICH_TEXT_DROP_INPUT_TYPE, data: null, composing: false });
        }),
    );
  }

  private refreshSharedCaret(reveal = false): void {
    if (this.sharedInput && this.sharedView)
      this.sharedInput.presentCaret(
        this.sharedView.caret,
        this.sharedView.collapsed,
        reveal && this.sharedInput.revealPending,
      );
  }

  revealCaret(): void {
    if (this.sharedInput && this.sharedView)
      this.sharedInput.presentCaret(this.sharedView.caret, this.sharedView.collapsed, true);
  }

  releaseSharedSelectionEcho(): void {
    if (this.isDisposed()) throw this.retiredError;
    this.sharedView?.projection.releaseSelectionEcho();
  }

  readSharedSelection(): {
    readonly revision: number;
    readonly selection: RichTextTreeSelection;
  } | null {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedView) throw new Error("Rich text surface has no shared presentation");
    const selection = rootSelection(this.root);
    if (!selection) return null;
    const observed = this.sharedView.projection.readSelection(selection, this.shadowRoots());
    return observed.type === "selection"
      ? { revision: this.sharedView.revision, selection: observed.selection }
      : null;
  }

  private shadowRoots(): ShadowRoot[] {
    const roots: ShadowRoot[] = [];
    for (
      let root = this.editor.getRootNode();
      root instanceof ShadowRoot;
      root = root.host.getRootNode()
    )
      roots.push(root);
    return roots;
  }

  // Resolved on every read, never cached: the renderer builds the surface
  // before its host is rooted in the window's shadow root, so the root at
  // construction is the document — and a document selection is retargeted to
  // the shadow host once the browser itself moves it (a click, a drag,
  // execCommand), which made `selection()` read null.
  private get root(): SelectionRoot {
    const rootNode = this.editor.getRootNode();
    return rootNode instanceof ShadowRoot ? rootNode : document;
  }
  private readonly policy: HtmlPolicy;
  private readonly rules: readonly EmbedRule[];
  private readonly embedSelector: string;
  /** `embedSelector`, with each rule narrowed to its already-selected form —
   *  the ONLY elements `setEmbedSelected` may clear. Clearing every
   *  `.selected` in the editor would strip the class off unrelated markup the
   *  document arrived with, and that drift would then persist through
   *  `getHtml()` → save → collab → undo. Stays generic over the caller's
   *  `EmbedRule`s: platform never names a specific app's embeds. */
  private readonly disposers: Dispose[] = [];

  // Session-scoped embed identity (Decision 2 — minted, never persisted).
  private embedIds = new WeakMap<Element, string>();
  private embedById = new Map<string, Element>();
  private embedSeq = 0;
  private selectedEmbedId: string | null = null;
  private selectedEmbedClass: { element: Element; original: string | null } | null = null;

  // Find highlights: one entry per RANGE, each holding the spans that paint it
  // (a match can straddle inline elements, so a range may need several spans).
  private hitSpans: HTMLSpanElement[][] = [];
  private readonly highlightName = `yore-rich-find-${crypto.randomUUID()}`;
  private selectionStyle: HTMLStyleElement | null = null;
  private highlightStyle: HTMLStyleElement | null = null;
  private sharedFind: { ranges: TextRange[]; active: number; text: string } | null = null;
  private sharedFindRanges: Range[] = [];

  private paintSharedSelection(range: Range): void {
    const css: { highlights?: HighlightRegistry } = CSS;
    const name = `${this.highlightName}-selection`;
    if (range.collapsed) {
      css.highlights?.delete(name);
      return;
    }
    if (typeof Highlight === "undefined" || !css.highlights)
      throw new Error("Rich selection highlight painting is unavailable");
    if (!this.selectionStyle) {
      const style = this.editor.ownerDocument.createElement("style");
      style.textContent = `::highlight(${name}) { background: ${cssColor(RICH_TEXT_PAGE_BLOCKS.findMatch)}; }`;
      const host = this.editor.parentElement;
      if (!host) throw new Error("Rich selection requires a mounted host");
      host.append(style);
      this.selectionStyle = style;
    }
    const highlight = new Highlight(range);
    highlight.priority = 2;
    css.highlights.set(name, highlight);
  }

  private clearSharedHighlights(): void {
    const css: { highlights?: HighlightRegistry } = CSS;
    css.highlights?.delete(this.highlightName);
    css.highlights?.delete(`${this.highlightName}-active`);
    this.highlightStyle?.remove();
    this.highlightStyle = null;
    this.sharedFind = null;
    this.sharedFindRanges = [];
  }

  private paintSharedHighlights(): void {
    const css: { highlights?: HighlightRegistry } = CSS;
    const find = this.sharedFind;
    if (!find) return;
    const map = this.map();
    if (map.text !== find.text) {
      this.clearSharedHighlights();
      return;
    }
    if (typeof Highlight === "undefined" || !css.highlights)
      throw new Error("Rich find highlight painting is unavailable");
    const ranges = find.ranges.map((value) => {
      const range = this.rangeFor(map, value);
      if (!range) throw new Error("Rich find range has no presentation");
      return range;
    });
    if (!this.highlightStyle) {
      const style = this.editor.ownerDocument.createElement("style");
      style.textContent = `::highlight(${this.highlightName}) { background: ${cssColor(RICH_TEXT_PAGE_BLOCKS.findMatch)}; } ::highlight(${this.highlightName}-active) { background: ${cssColor(RICH_TEXT_PAGE_BLOCKS.findActive)}; color: rgb(var(--c-fg)); }`;
      const host = this.editor.parentElement;
      if (!host) throw new Error("Rich find requires a mounted host");
      host.append(style);
      this.highlightStyle = style;
    }
    this.sharedFindRanges = ranges;
    css.highlights.set(this.highlightName, new Highlight(...ranges));
    const activeRange = ranges[find.active];
    const active = new Highlight(...(activeRange ? [activeRange] : []));
    active.priority = 1;
    css.highlights.set(`${this.highlightName}-active`, active);
  }

  private geometryHandlers = new Set<(e: { id: string; rect: Rect } | null) => void>();
  private shiftHeld = false;
  private composing = false;

  constructor(host: HTMLElement, opts: RichTextOpts) {
    const hostNode = host;
    this.policy = opts.policy;
    this.rules = opts.embeds ?? [];
    this.embedSelector = this.rules.map((r) => r.selector).join(", ");

    const editor = document.createElement("div");
    editor.className = opts.className;
    editor.setAttribute("contenteditable", "true");
    if (opts.spellcheck !== undefined) {
      editor.setAttribute("spellcheck", opts.spellcheck ? "true" : "false");
    }
    hostNode.appendChild(editor);
    this.editor = editor;

    const contentCss = `${opts.contentCss}\n${CAPACITY_CSS}`;
    if (!adoptMicroSheet(host, contentCss))
      this.disposers.push(adoptElementWhenRooted(host, contentCss));

    // Composition state is tracked HERE, once, for the surface's lifetime —
    // never inside `onComposition`, which only exists if a program subscribes.
    // `isComposing()` has to be true for a program that never listens for
    // composition at all (the Enter/Escape guard in a cell editor is exactly
    // that shape). Same posture as `text-input.ts`'s `attachTextField`.
    const onCompStart = () => {
      this.composing = true;
    };
    const onCompEnd = () => {
      this.composing = false;
    };
    editor.addEventListener("compositionstart", onCompStart);
    editor.addEventListener("compositionend", onCompEnd);
    this.disposers.push(() => {
      editor.removeEventListener("compositionstart", onCompStart);
      editor.removeEventListener("compositionend", onCompEnd);
    });

    // Shift tracking for the paste sample (see PasteSample.shift / #880).
    const onKeyState = (e: Event) => {
      this.shiftHeld = (e as KeyboardEvent).shiftKey;
    };
    editor.addEventListener("keydown", onKeyState, true);
    editor.addEventListener("keyup", onKeyState, true);
    this.disposers.push(() => {
      editor.removeEventListener("keydown", onKeyState, true);
      editor.removeEventListener("keyup", onKeyState, true);
    });

    // The platform owns the selected embed's live geometry: the popover above
    // must stay pinned to it through editor scroll and host resize.
    const report = () => {
      this.reportGeometry();
      this.refreshSharedCaret();
    };
    editor.addEventListener("scroll", report);
    editor.ownerDocument.addEventListener("scroll", report, true);
    const ro = new ResizeObserver(report);
    ro.observe(editor);
    this.disposers.push(() => {
      editor.removeEventListener("scroll", report);
      editor.ownerDocument.removeEventListener("scroll", report, true);
      ro.disconnect();
    });
  }

  // ── offset space ───────────────────────────────────────────────────────
  private map(): OffsetMap {
    return buildOffsetMap(asOffsetNode(this.editor), {
      isEmbed: (n) => {
        if (!this.embedSelector) return false;
        const node = asDomNode(n);
        return node.nodeType === 1 && (node as Element).matches(this.embedSelector);
      },
    });
  }

  private rangeFor(map: OffsetMap, r: TextRange): Range | null {
    const from = Math.min(r.from, r.to);
    const to = Math.max(r.from, r.to);
    const a = map.pointAt(from, "start");
    const b = map.pointAt(to, "end");
    try {
      const range = document.createRange();
      range.setStart(asDomNode(a.node), a.offset);
      range.setEnd(asDomNode(b.node), b.offset);
      return range;
    } catch {
      return null;
    }
  }

  private applyRange(range: Range | null): void {
    if (!range) return;
    const sel = rootSelection(this.root);
    if (!sel) return;
    try {
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* the range's nodes may have been replaced by an edit */
    }
  }

  private parse(html: string, policy?: HtmlPolicy): DocumentFragment {
    // The shared codec admits it (`rich-text-html.ts`); a document of its own,
    // which runs and loads nothing, makes the nodes.
    const admitted = parseRichHtml(html, policy ?? this.policy).html;
    const doc = new DOMParser().parseFromString(admitted, "text/html");
    for (const element of doc.body.querySelectorAll(`[${richTextColorAttribute}]`))
      applyRichTextColor(element);
    const frag = document.createDocumentFragment();
    for (const node of Array.from(doc.body.childNodes)) frag.appendChild(node);
    return frag;
  }

  // ── content ────────────────────────────────────────────────────────────

  /** The editor's markup, with find highlights stripped so they can never
   *  reach the persisted body, the collab payload or an undo snapshot. */
  getHtml(): string {
    if (this.sharedOwned) return this.sharedSnapshot().current.source;
    this.assertBrowserOwner();
    if (!this.selectedEmbedClass && !this.editor.querySelector("span." + HIT_CLASS))
      return this.editor.innerHTML;
    return this.serializeClone(this.cloneContent());
  }

  private sharedSnapshot() {
    if (this.isDisposed()) throw this.retiredError;
    const snapshot = this.sharedOwner?.presented;
    if (!snapshot) throw new Error("Rich read requires a presented shared owner");
    return snapshot;
  }

  /** Await document admission and its installed presentation. */
  async loadHtml(source: string): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwned) {
      this.setHtml(source);
      return this.getHtml();
    }
    if (!this.sharedOwner) throw new Error("Rich load requires a shared owner port");
    const snapshot = await this.sharedOwner.load(source);
    if (this.isDisposed()) throw this.retiredError;
    return snapshot.current.source;
  }

  /** Structural load is supported only by the shared owner, whose worker can
   * admit the tree without a DOMParser round trip. */
  async loadTree(root: RichTextTreeNode): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwner) throw new Error("Rich tree load requires a shared owner port");
    const snapshot = await this.sharedOwner.loadTree(root);
    if (this.isDisposed()) throw this.retiredError;
    return snapshot.current.source;
  }

  async receiveHtml(source: string): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwned) {
      this.setHtml(source);
      return this.getHtml();
    }
    const received = await this.requireSharedOwner().receive({ html: source });
    if (this.isDisposed()) throw this.retiredError;
    return received.current.source;
  }

  /** Null when the document is no longer `over`, or text is being composed. */
  async receiveOver(content: RichTextReceipt, over: string): Promise<string | null> {
    if (this.isDisposed()) throw this.retiredError;
    const received = await this.requireSharedOwner().receiveOver(content, over);
    if (this.isDisposed()) throw this.retiredError;
    return received && received.current.source;
  }

  /** Null when the document holds another tree than the change is for, or when
   * the change reaches a paragraph that text is being composed in. */
  async applyChange(change: RichTextChange): Promise<RichTextState | null> {
    if (this.isDisposed()) throw this.retiredError;
    const changed = await this.requireSharedOwner().applyChange(change);
    if (this.isDisposed()) throw this.retiredError;
    return changed && richTextState(changed);
  }

  /** Capture the operations accepted before this call. Shared persistence uses
   * committed source bytes, never the provisional view or host serialization. */
  async checkpointHtml(standalone = false): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwned) return standalone ? this.getStandaloneHtml() : this.getHtml();
    if (!this.sharedOwner) throw new Error("Rich checkpoint requires a shared owner port");
    if (standalone)
      return this.sharedOwner.checkpoint(async (snapshot, signal) => {
        const projection = await buildRichTextProjection(
          this.editor.ownerDocument,
          snapshot.current.root,
          { signal },
        );
        if (this.isDisposed()) throw this.retiredError;
        const host = this.editor.parentElement;
        if (!host) throw new Error("Rich standalone export requires a mounted host");
        const clone = this.editor.cloneNode(false) as HTMLElement;
        clone.removeAttribute("id");
        clone.setAttribute("aria-hidden", "true");
        clone.setAttribute("contenteditable", "false");
        Object.assign(clone.style, {
          position: "fixed",
          visibility: "hidden",
          pointerEvents: "none",
          width: "1px",
          height: "1px",
          left: "0",
          top: "0",
          overflow: "hidden",
        });
        projection.install(clone);
        host.append(clone);
        try {
          // Resolve the captured tree in the same inherited theme context. It
          // never becomes the editing surface and is removed synchronously.
          for (const element of clone.querySelectorAll<HTMLElement>("[style]")) {
            if (LIVE_COLOR.test(element.style.color))
              element.style.color = getComputedStyle(element).color;
          }
          for (const element of clone.querySelectorAll(`[${richTextColorAttribute}]`))
            element.removeAttribute(richTextColorAttribute);
          clone.remove();
          projection.expandDetachedSource();
          return this.serializeClone(clone);
        } finally {
          clone.remove();
        }
      });
    const checkpoint = this.sharedOwner.flush();
    const snapshot = await checkpoint;
    if (this.isDisposed()) throw this.retiredError;
    return snapshot.current.source;
  }

  /** The committed shared model, without projecting it through DOM nodes. */
  async checkpointTree(): Promise<RichTextTreeNode> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwner) throw new Error("Rich tree checkpoint requires a shared owner port");
    const snapshot = await this.sharedOwner.flush();
    if (this.isDisposed()) throw this.retiredError;
    return snapshot.current.root;
  }

  /** The HTML projection and tree are read from one committed worker revision. */
  async checkpointDocument(): Promise<RichTextState> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.sharedOwner) throw new Error("Rich document checkpoint requires a shared owner port");
    const snapshot = await this.sharedOwner.flush();
    if (this.isDisposed()) throw this.retiredError;
    return richTextState(snapshot);
  }

  /** The currently presented immutable shared document tree. */
  getTree(): RichTextTreeNode {
    if (this.isDisposed()) throw this.retiredError;
    return this.sharedSnapshot().current.root;
  }

  /** Strip only selection chrome this surface added, preserving authored classes. */
  private cloneContent(): HTMLElement {
    const clone = this.editor.cloneNode(true) as HTMLElement;
    const selected = this.selectedEmbedClass;
    if (selected && this.editor.contains(selected.element)) {
      const index = Array.from(this.editor.querySelectorAll("*")).indexOf(selected.element);
      const copy = clone.querySelectorAll("*")[index];
      if (!copy) throw new RangeError(`Selected rich embed clone ${String(index)} is missing`);
      if (selected.original === null) copy.removeAttribute("class");
      else copy.setAttribute("class", selected.original);
    }
    return clone;
  }

  private clearEmbedSelection(): void {
    const selected = this.selectedEmbedClass;
    if (selected) {
      if (selected.original === null) selected.element.removeAttribute("class");
      else selected.element.setAttribute("class", selected.original);
    }
    this.selectedEmbedClass = null;
    this.selectedEmbedId = null;
  }

  private serializeClone(clone: HTMLElement): string {
    for (const span of clone.querySelectorAll("span." + HIT_CLASS)) {
      const parent = span.parentNode;
      if (!parent) throw new Error("Find highlight is detached");
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
    }
    return clone.innerHTML;
  }

  /** The markup for a file that leaves the desktop (HTML export): every
   *  theme colour — a `var()` or `light-dark()` in an inline `color` — is
   *  written as the colour it paints now, since nothing outside can resolve
   *  it. The live content keeps the token. */
  getStandaloneHtml(): string {
    this.assertBrowserOwner();
    const clone = this.cloneContent();
    const originals = this.editor.querySelectorAll<HTMLElement>("[style]");
    const copies = clone.querySelectorAll<HTMLElement>("[style]");
    originals.forEach((element, index) => {
      const copy = copies[index];
      if (!copy) throw new RangeError(`Standalone rich text clone ${String(index)} is missing`);
      if (LIVE_COLOR.test(element.style.color)) copy.style.color = getComputedStyle(element).color;
    });
    for (const element of clone.querySelectorAll(`[${richTextColorAttribute}]`))
      element.removeAttribute(richTextColorAttribute);
    return this.serializeClone(clone);
  }

  /** Replace the content. Sanitizes with `policy` (or the surface's default),
   *  and re-mints every embed identity. */
  setHtml(html: string, policy?: HtmlPolicy): void {
    this.assertBrowserOwner();
    const content = html ? this.parse(html, policy) : null;
    while (this.editor.firstChild) this.editor.removeChild(this.editor.firstChild);
    this.hitSpans = [];
    this.embedById.clear();
    this.embedIds = new WeakMap();
    this.clearEmbedSelection();
    if (content) this.editor.appendChild(content);
  }

  /** The offset space's authority — see `text-offsets.ts`. */
  getText(): string {
    if (this.sharedOwned) return this.sharedSnapshot().state.text;
    return this.map().text;
  }

  /** The RENDERED text (`innerText`) — what word/character counts and the
   *  awareness payload are computed from. NOT the offset space. */
  plainText(): string {
    // A shared document is read from its presented tree with the HTML
    // standard's innerText algorithm, which `innerText` itself only follows
    // while the editor is rendered: Page counts while its window is still
    // hidden, where `innerText` is `textContent` and drops every block break.
    if (this.sharedOwned)
      return richRenderedText(this.sharedSnapshot().presentation.root, isRichEmbed);
    return this.editor.innerText || "";
  }

  async historyAction(action: "undo" | "redo"): Promise<string> {
    this.sharedSnapshot();
    const snapshot = await this.requireSharedOwner().input({ type: action });
    if (this.isDisposed()) throw this.retiredError;
    for (const handler of this.sharedInputHandlers)
      handler({ inputType: richHistoryInputType(action), data: null, composing: false });
    return snapshot.current.source;
  }

  history() {
    if (this.isDisposed()) throw this.retiredError;
    return this.sharedOwned ? this.sharedSnapshot().history : null;
  }

  length(): number {
    if (this.sharedOwned) return this.sharedSnapshot().state.text.length;
    return this.map().length;
  }

  /** The editor element as a platform handle — for the one seam that still
   *  needs a live element below the boundary (`js/export-pdf.ts` rasterizes it
   *  for PDF export). A program passes it on; it cannot read it. */
  contentHost(): HTMLElement {
    return this.editor;
  }

  /** The host box's viewport rect — the positioning origin a program anchors
   *  an in-editor popover against. */
  hostRect(): Rect {
    const parent = this.editor.parentElement ?? this.editor;
    return toRect(parent.getBoundingClientRect());
  }

  // ── selection ──────────────────────────────────────────────────────────
  selection(): TextSelection | null {
    if (this.sharedOwned) {
      const { anchor, focus } = this.sharedSnapshot().state.selection;
      return {
        from: Math.min(anchor, focus),
        to: Math.max(anchor, focus),
        direction: anchor === focus ? "none" : anchor < focus ? "forward" : "backward",
      };
    }
    const live = liveRangeWithin(this.root, this.editor);
    if (!live) return null;
    const map = this.map();
    const from = map.offsetOf(asOffsetNode(live.startContainer), live.startOffset);
    const to = map.offsetOf(asOffsetNode(live.endContainer), live.endOffset);
    if (from == null || to == null) return null;
    const sel = rootSelection(this.root);
    let direction: TextSelection["direction"] = from === to ? "none" : "forward";
    if (sel && sel.anchorNode && sel.focusNode && from !== to) {
      const anchor = map.offsetOf(asOffsetNode(sel.anchorNode), sel.anchorOffset);
      const focus = map.offsetOf(asOffsetNode(sel.focusNode), sel.focusOffset);
      if (anchor != null && focus != null && focus < anchor) direction = "backward";
    }
    return { from, to, direction };
  }

  select(r: TextRange): void {
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      this.requireSharedInput().observeCommand(
        this.requireSharedOwner().selectText(snapshot.state.text, { anchor: r.from, focus: r.to }),
      );
      return;
    }
    this.applyRange(this.rangeFor(this.map(), r));
  }

  selectedText(): string {
    if (this.sharedOwned) {
      this.sharedSnapshot();
      if (!this.sharedView) throw new Error("Rich selection has no presentation");
      return this.sharedView.selected.toString();
    }
    const live = liveRangeWithin(this.root, this.editor);
    return live ? live.toString() : "";
  }

  // ── editing ────────────────────────────────────────────────────────────

  /** `document.execCommand`, wrapped. Deprecated and deliberately kept: it IS
   *  the current behaviour, and reimplementing formatting above it would
   *  guarantee behaviour change on a phase whose bar is zero behaviour change.
   *  The `focus()` first is load-bearing — execCommand acts on the document
   *  selection, which requires the editor to hold focus. */
  format(cmd: string, value?: string): void {
    if (this.sharedOwned) {
      this.sharedSnapshot();
      if (cmd === "copy" || cmd === "cut") {
        this.requireSharedInput().copy(cmd === "cut");
        return;
      }
      // The shared mapper validates the retained command vocabulary, including
      // explicit rejection of unsupported browser-only commands.
      const work =
        cmd === "insertText"
          ? this.requireSharedOwner().input({ type: "insert-text", text: value ?? "" })
          : this.requireSharedOwner().format(cmd as RichTextFormatCommand, value);
      const inputType = richFormatInputType(cmd);
      this.requireSharedInput().observeCommand(
        work.then(() => {
          if (this.isDisposed()) throw this.retiredError;
          for (const handler of this.sharedInputHandlers)
            handler({
              inputType,
              data: cmd === "insertText" ? (value ?? "") : null,
              composing: false,
            });
        }),
      );
      return;
    }
    this.assertBrowserOwner();
    this.editor.focus();
    // oxlint-disable-next-line typescript/no-deprecated -- Browser-owned contenteditable requires native undo/formatting semantics on this compatibility path.
    document.execCommand(cmd, false, value);
  }

  /** Tab in the document (`rich-tab-target.ts`): a list item indents, a
   * table cell moves on to the next. False leaves Tab to focus traversal. */
  tab(backward: boolean): boolean {
    if (!this.sharedOwned) return false;
    const snapshot = this.sharedSnapshot();
    const target = richTabTarget(snapshot.presentation.root, snapshot.selection, backward);
    if (!target) return false;
    if (target.kind === "list") {
      if (!this.editable) return false;
      this.format(backward ? "outdent" : "indent");
      return true;
    }
    const html = snapshot.presentation.html;
    this.requireSharedInput().observeCommand(
      this.requireSharedOwner().selectFromHost((value) =>
        promiseFrom(() => {
          if (value.presentation.html !== html) throw new Error("Rich tab outlived its document");
          return target.selection;
        }),
      ),
    );
    return true;
  }

  /** Colour the selection. A fixed colour is plain `foreColor`. A theme
   *  colour or a light/dark pair is stored as an inline `color` that stays a
   *  `var()` / `light-dark()`, so the text follows the accent and mode: the
   *  command runs with a sentinel literal, and a capture listener rewrites it
   *  before the editor's own `input` listeners run — the undo snapshot, save
   *  and collab payload all see the final markup. */
  textColor(color: ThemeColor): void {
    if (this.sharedOwned) {
      this.sharedSnapshot();
      this.requireSharedInput().observeCommand(
        this.requireSharedOwner()
          .input({ type: "text-color", color })
          .then(() => {
            if (this.isDisposed()) throw this.retiredError;
            for (const handler of this.sharedInputHandlers)
              handler({ inputType: RICH_TEXT_COLOR_INPUT_TYPE, data: null, composing: false });
          }),
      );
      return;
    }
    this.assertBrowserOwner();
    if ("rgb" in color && color.opacity >= 1) {
      const hex = color.rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");
      this.format("foreColor", `#${hex}`);
      return;
    }
    const css = cssColor(color);
    const rewrite = () => {
      for (const font of this.editor.querySelectorAll<HTMLElement>(
        `font[color="${THEME_COLOR_SENTINEL}"]`,
      )) {
        font.removeAttribute("color");
        font.style.color = css;
      }
    };
    this.editor.addEventListener("input", rewrite, { capture: true });
    try {
      this.format("foreColor", THEME_COLOR_SENTINEL);
    } finally {
      this.editor.removeEventListener("input", rewrite, { capture: true });
      rewrite();
    }
  }

  formatState(cmds: readonly string[]): { active: Set<string>; block: string } {
    const active = new Set<string>();
    if (this.sharedOwned) {
      const value = this.sharedSnapshot();
      const states: Record<string, boolean | null> = {
        ...value.fontFormat,
        ...value.scriptFormat,
        ...value.decorationFormat,
        justifyLeft: value.paragraphFormat.alignment === "left",
        justifyCenter: value.paragraphFormat.alignment === "center",
        justifyRight: value.paragraphFormat.alignment === "right",
        insertUnorderedList: value.listKind === "UL",
        insertOrderedList: value.listKind === "OL",
      };
      for (const cmd of cmds) if (states[cmd] === true) active.add(cmd);
      return { active, block: value.paragraphFormat.tag ?? "" };
    }
    for (const cmd of cmds) {
      try {
        // oxlint-disable-next-line typescript/no-deprecated -- Browser-owned contenteditable requires native undo/formatting semantics on this compatibility path.
        if (document.queryCommandState(cmd)) active.add(cmd);
      } catch {
        /* unsupported */
      }
    }
    let block = "";
    try {
      // oxlint-disable-next-line typescript/no-deprecated -- Browser-owned contenteditable requires native undo/formatting semantics on this compatibility path.
      block = (document.queryCommandValue("formatBlock") || "").toUpperCase();
    } catch {
      /* swallow */
    }
    return { active, block: block.replace(/[<>]/g, "") };
  }

  /** Insert text at the caret through `execCommand` — undoable, and it fires
   *  `input` exactly as typing does (the shift-paste path). */
  insertText(text: string): void {
    this.format("insertText", text);
  }

  remoteTextInput(
    input:
      | { readonly type: "text"; readonly text: string }
      | {
          readonly type: "preedit";
          readonly text: string;
          readonly start: number;
          readonly length: number;
        }
      | { readonly type: "cancel-composition" },
  ): boolean {
    if (this.disposed || !this.editable) return false;
    if (this.sharedInput) return this.sharedInput.remoteInput(input);
    if (input.type !== "text") return false;
    this.insertText(input.text);
    return true;
  }

  /** Programmatic Range surgery over an offset range: delete it and put `text`
   *  in its place. Deliberately does NOT fire `input` — find's Replace has
   *  always scheduled its own save rather than going through the edit path. */
  async replaceRanges(values: readonly TextRange[], text: string): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    const ranges = richReplacementRanges(values, this.length());
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        command: { type: "replace-ranges", ranges, text },
      });
      if (this.isDisposed()) throw this.retiredError;
      return result.current.source;
    }
    for (let i = ranges.length - 1; i >= 0; i--) {
      const range = ranges[i];
      if (!range) throw new RangeError(`Rich text range ${String(i)} is missing`);
      this.replaceRange(range, text);
    }
    return this.getHtml();
  }

  replaceRange(r: TextRange, text: string): void {
    this.assertBrowserOwner();
    const range = this.rangeFor(this.map(), r);
    if (!range) return;
    range.deleteContents();
    if (text) range.insertNode(document.createTextNode(text));
    range.collapse(false);
  }

  /** Paste-shaped insert: replace `at` (or the live selection) with `html`. */
  insertHtml(html: string, at?: TextRange, policy?: HtmlPolicy): void {
    this.assertBrowserOwner();
    const frag = this.parse(html, policy);
    if (!frag.firstChild) return;
    const map = this.map();
    const range = at ? this.rangeFor(map, at) : liveRangeWithin(this.root, this.editor);
    if (!range) {
      this.editor.appendChild(frag);
      return;
    }
    range.deleteContents();
    range.insertNode(frag);
    range.collapse(false);
    this.applyRange(range);
  }

  /** Paste-shaped plain-text insert over `at`: each line break becomes a
   *  `<br>` (a bare `\n` in a text node would render as a space), and the
   *  caret lands after the text. Like `insertHtml`, it fires no `input`. */
  async pasteText(text: string, at: TextRange, html = ""): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    richReplacementRanges([at], this.length());
    if (!text && !html) return this.getHtml();
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        // The paste key's command: the session says foreign HTML in the
        // document's vocabulary and splits blocks, the same for both.
        command: {
          type: "paste",
          range: { ...at },
          content: html ? { type: "html", html } : { type: "paste-text", text },
        },
      });
      if (this.isDisposed()) throw this.retiredError;
      return result.current.source;
    }
    this.pasteBrowserText(text, at);
    return this.getHtml();
  }

  private pasteBrowserText(text: string, at: TextRange): void {
    this.assertBrowserOwner();
    const frag = document.createDocumentFragment();
    text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .forEach((line, i) => {
        if (i > 0) frag.appendChild(document.createElement("br"));
        if (line) frag.appendChild(document.createTextNode(line));
      });
    const last = frag.lastChild;
    const range = this.rangeFor(this.map(), at);
    if (!range || !last) return;
    range.deleteContents();
    range.insertNode(frag);
    range.setStartAfter(last);
    range.collapse(true);
    this.applyRange(range);
  }

  /** Atomic-embed-shaped insert — `insertNodeAtRange`'s zero-width-space
   *  sandwich, so the caret can always be placed on either side of an
   *  otherwise unselectable inline object, with the caret left after it. */
  async insertInline(html: string, at?: TextRange, policy?: HtmlPolicy): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    if (!this.sharedOwned) {
      this.insertBrowserInline(html, at, policy);
      return this.getHtml();
    }
    if (policy) throw new Error("Shared rich insertion requires the mounted document policy");
    const snapshot = this.sharedSnapshot();
    const result = await this.requireSharedOwner().apply({
      session: this.requireSharedOwner().session,
      baseRevision: snapshot.state.revision,
      command: { type: "insert-inline", html, ...(at ? { range: at } : {}) },
    });
    if (this.isDisposed()) throw this.retiredError;
    return result.current.source;
  }

  private insertBrowserInline(html: string, at?: TextRange, policy?: HtmlPolicy): void {
    this.assertBrowserOwner();
    const content = this.parse(html, policy);
    if (!content.firstChild) return;
    const map = this.map();
    const sel = rootSelection(this.root);
    if (!sel) return;
    let target = at ? this.rangeFor(map, at) : liveRangeWithin(this.root, this.editor);
    if (!target || !this.editor.contains(target.startContainer)) {
      target = document.createRange();
      target.selectNodeContents(this.editor);
      target.collapse(false);
    }
    this.applyRange(target);
    const before = document.createTextNode("​");
    const after = document.createTextNode("​");
    const frag = document.createDocumentFragment();
    frag.appendChild(before);
    frag.appendChild(content);
    frag.appendChild(after);
    const r = sel.getRangeAt(0);
    r.deleteContents();
    r.insertNode(frag);
    const place = document.createRange();
    place.setStartAfter(after);
    place.collapse(true);
    this.applyRange(place);
  }

  /** The anchor covering `pos`, or null. */
  linkAt(pos: number): LinkInfo | null {
    const map = this.map();
    // An offset at an anchor's trailing edge is NUMERICALLY the same as the
    // one starting the next leaf, so `pointAt(pos, "start")` resolves that
    // following node and the anchor is lost — the caret sitting just after a
    // link would open "Insert Link" instead of "Edit Link". The classic code
    // walked the ancestors of the LIVE range's own startContainer, which keeps
    // the affinity the browser recorded, so prefer that container whenever the
    // live caret is the very position being asked about.
    const live = liveRangeWithin(this.root, this.editor);
    const liveAt = live ? map.offsetOf(asOffsetNode(live.startContainer), live.startOffset) : null;
    const from: Node =
      live && liveAt === pos ? live.startContainer : asDomNode(map.pointAt(pos, "start").node);
    let cur: Node | null = from;
    while (cur && cur !== this.editor) {
      if (cur.nodeType === 1 && (cur as Element).tagName === "A") {
        const a = cur as HTMLAnchorElement;
        const span = map.spanOf(asOffsetNode(a));
        return {
          from: span?.start ?? pos,
          to: span?.end ?? pos,
          href: a.getAttribute("href") ?? "",
          text: a.textContent,
        };
      }
      cur = cur.parentNode;
    }
    return null;
  }

  /** Create, retarget or remove a link over `r`. `href: null` unwraps an
   *  existing anchor (leaving its text); otherwise an existing anchor is
   *  retargeted in place and a fresh one is inserted when there is none. */
  async setLink(r: TextRange, link: { href: string | null; text?: string }): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        command: {
          type: "set-link",
          range: { ...r },
          href: link.href,
          ...(link.text === undefined ? {} : { text: link.text }),
        },
      });
      if (this.isDisposed()) throw this.retiredError;
      return result.current.source;
    }
    this.setBrowserLink(r, link);
    return this.getHtml();
  }

  private setBrowserLink(r: TextRange, link: { href: string | null; text?: string }): void {
    this.assertBrowserOwner();
    const existing = this.anchorAt(r.from);
    if (link.href === null) {
      if (existing) existing.replaceWith(document.createTextNode(existing.textContent || ""));
      return;
    }
    if (existing) {
      existing.setAttribute("href", link.href);
      existing.removeAttribute("target");
      existing.setAttribute("rel", "noopener noreferrer");
      const text = link.text;
      if (text && text !== existing.textContent) existing.textContent = text;
      return;
    }
    const a = document.createElement("a");
    a.href = link.href;
    a.setAttribute("rel", "noopener noreferrer");
    a.textContent = link.text ?? link.href;
    this.insertBrowserInline(a.outerHTML, r);
  }

  private anchorAt(pos: number): HTMLAnchorElement | null {
    const point = this.map().pointAt(pos, "start");
    let cur: Node | null = asDomNode(point.node);
    while (cur && cur !== this.editor) {
      if (cur.nodeType === 1 && (cur as Element).tagName === "A") return cur as HTMLAnchorElement;
      cur = cur.parentNode;
    }
    return null;
  }

  // ── find highlighting (the platform owns the paint) ────────────────────

  setHighlights(ranges: readonly TextRange[], activeIndex: number): void {
    if (this.sharedOwned) {
      this.sharedSnapshot();
      if (!ranges.length) {
        this.clearSharedHighlights();
        return;
      }
      // Validation copies the ranges; preserve caller order for the active index.
      richReplacementRanges(ranges, this.length());
      this.sharedFind = {
        ranges: ranges.map((value) => ({ ...value })),
        active: activeIndex,
        text: this.getText(),
      };
      this.paintSharedHighlights();
      return;
    }
    this.assertBrowserOwner();
    this.clearHighlights();
    if (ranges.length === 0) return;
    const map = this.map();

    // Group every range's per-text-node slices by node, so a text node is
    // rebuilt exactly once even when several matches land in it.
    interface Piece {
      start: number;
      end: number;
      rangeIdx: number;
    }
    const byNode = new Map<Text, Piece[]>();
    ranges.forEach((r, rangeIdx) => {
      for (const slice of textSlices(map, r)) {
        const list = byNode.get(slice.node) ?? [];
        list.push({ start: slice.start, end: slice.end, rangeIdx });
        byNode.set(slice.node, list);
      }
    });

    const spansByRange: HTMLSpanElement[][] = ranges.map(() => []);
    for (const [node, pieces] of byNode) {
      pieces.sort((a, b) => a.start - b.start);
      const value = node.nodeValue ?? "";
      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const piece of pieces) {
        if (piece.start < cursor || piece.end <= piece.start) continue;
        if (piece.start > cursor) {
          frag.appendChild(document.createTextNode(value.slice(cursor, piece.start)));
        }
        const span = document.createElement("span");
        span.className = HIT_CLASS;
        span.textContent = value.slice(piece.start, piece.end);
        frag.appendChild(span);
        checkedInvariant(
          spansByRange[piece.rangeIdx],
          "required spansByRange[piece.rangeIdx]",
        ).push(span);
        cursor = piece.end;
      }
      if (cursor === 0) continue;
      if (cursor < value.length) frag.appendChild(document.createTextNode(value.slice(cursor)));
      node.replaceWith(frag);
    }

    this.hitSpans = spansByRange;
    this.markActive(activeIndex);
  }

  private markActive(index: number): void {
    for (const spans of this.hitSpans) {
      for (const span of spans) span.classList.remove(HIT_ACTIVE_CLASS);
    }
    for (const span of this.hitSpans[index] ?? []) span.classList.add(HIT_ACTIVE_CLASS);
  }

  clearHighlights(): void {
    if (this.sharedOwned) {
      this.clearSharedHighlights();
      return;
    }
    this.assertBrowserOwner();
    for (const span of this.editor.querySelectorAll("span." + HIT_CLASS)) {
      const parent = span.parentNode;
      if (!parent) throw new Error("Find highlight is detached");
      while (span.firstChild) parent.insertBefore(span.firstChild, span);
      parent.removeChild(span);
    }
    this.editor.normalize();
    this.hitSpans = [];
  }

  /** Make match `index` the active one: repaint it, scroll it into view, and
   *  put the editor selection on it so a Replace acts on it. */
  revealHighlight(index: number): void {
    if (this.sharedOwned) {
      const find = this.sharedFind;
      if (!find?.ranges[index]) return;
      find.active = index;
      this.paintSharedHighlights();
      const range = index < 0 ? undefined : this.sharedFindRanges.at(index);
      const element =
        range?.startContainer.nodeType === 1
          ? (range.startContainer as Element)
          : range?.startContainer.parentElement;
      element?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      this.select(find.ranges[index]);
      return;
    }
    this.markActive(index);
    const spans = index < 0 ? undefined : this.hitSpans.at(index);
    if (!spans || spans.length === 0) return;
    checkedInvariant(spans[0], "required spans[0]").scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
    const range = document.createRange();
    range.setStartBefore(checkedInvariant(spans[0], "required spans[0]"));
    range.setEndAfter(
      checkedInvariant(spans[spans.length - 1], "required spans[spans.length - 1]"),
    );
    this.applyRange(range);
  }

  // ── embeds ─────────────────────────────────────────────────────────────

  private idFor(el: Element): string {
    let id = this.embedIds.get(el);
    if (!id) {
      id = "e" + String(++this.embedSeq);
      this.embedIds.set(el, id);
      this.embedById.set(id, el);
    }
    return id;
  }

  private kindFor(el: Element): string {
    for (const rule of this.rules) {
      if (el.matches(rule.selector)) return rule.kind;
    }
    return "";
  }

  private infoFor(el: Element, from: number): EmbedInfo {
    return {
      id: this.idFor(el),
      kind: this.kindFor(el),
      from,
      rect: toRect(el.getBoundingClientRect()),
    };
  }

  embedAt(pos: number): EmbedInfo | null {
    const map = this.map();
    for (const embed of map.embeds) {
      if (embed.start === pos) return this.infoFor(asDomNode(embed.node) as Element, embed.start);
    }
    return null;
  }

  /** The embed currently marked selected, if it is still in the document. */
  selectedEmbed(): EmbedInfo | null {
    const el = this.selectedEmbedId ? this.embedById.get(this.selectedEmbedId) : null;
    if (!el || !this.editor.contains(el)) return null;
    return this.infoFor(el, this.offsetOfEmbed(el));
  }

  private offsetOfEmbed(el: Element): number {
    return this.map().spanOf(asOffsetNode(el))?.start ?? 0;
  }

  setEmbedSelected(id: string | null): void {
    this.clearEmbedSelection();
    const element = id ? this.embedById.get(id) : null;
    if (element && this.editor.contains(element)) {
      this.selectedEmbedId = id;
      this.selectedEmbedClass = { element, original: element.getAttribute("class") };
      element.classList.add(EMBED_SELECTED_CLASS);
    }
    this.reportGeometry();
  }

  async replaceEmbed(id: string, html: string, policy?: HtmlPolicy): Promise<string | null> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    const el = this.embedById.get(id);
    if (!el || !this.editor.contains(el)) throw new Error("Rich object identity is stale");
    if (this.sharedOwned) {
      if (policy) throw new Error("Shared rich replacement requires the mounted document policy");
      const snapshot = this.sharedSnapshot();
      const span = this.map().spanOf(asOffsetNode(el));
      if (!span) throw new Error("Rich object has no document span");
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        command: { type: "replace-embed", html, range: { from: span.start, to: span.end } },
      });
      if (this.isDisposed()) throw this.retiredError;
      if (result.state.revision === snapshot.state.revision) return null;
      if (this.sharedView?.revision !== result.state.revision)
        throw new Error("Rich object replacement presentation was superseded");
      const replacement = this.embedAt(span.start);
      if (!replacement) throw new Error("Rich replacement has no presented object");
      return replacement.id;
    }
    this.assertBrowserOwner();
    const frag = this.parse(html, policy);
    const replacement = frag.firstElementChild;
    if (!replacement) return null;
    el.replaceWith(replacement);
    this.embedById.delete(id);
    return this.idFor(replacement);
  }

  async removeEmbed(id: string): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    const el = this.embedById.get(id);
    if (!el || !this.editor.contains(el)) throw new Error("Rich object identity is stale");
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      const span = this.map().spanOf(asOffsetNode(el));
      if (!span) throw new Error("Rich object has no document span");
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        command: {
          type: "replace",
          label: "Delete object",
          range: { from: span.start, to: span.end },
          content: { type: "text", text: "" },
        },
      });
      if (this.isDisposed()) throw this.retiredError;
      return result.current.source;
    }
    this.assertBrowserOwner();
    el.remove();
    this.embedById.delete(id);
    if (this.selectedEmbedId === id) this.clearEmbedSelection();
    this.reportGeometry();
    return this.getHtml();
  }

  /** One-shot re-read of an embed's viewport box. */
  embedRect(id: string): Rect | null {
    const el = this.embedById.get(id);
    if (!el || !this.editor.contains(el)) return null;
    return toRect(el.getBoundingClientRect());
  }

  /** A single inline style property on an embed (Page's float layout, which
   *  round-trips through the saved HTML). */
  embedStyle(id: string, prop: string): string {
    const el = this.embedById.get(id);
    if (!el || !(el instanceof HTMLElement || el instanceof SVGElement)) return "";
    return el.style.getPropertyValue(prop);
  }

  async setEmbedLayout(id: string, layout: "left" | "right" | "inline"): Promise<string> {
    if (this.isDisposed()) throw this.retiredError;
    if (!this.editable) throw new Error("Rich editing document is read only");
    const element = this.embedById.get(id);
    if (!element || !this.editor.contains(element))
      throw new Error("Rich object identity is stale");
    let selected = id;
    if (this.sharedOwned) {
      const snapshot = this.sharedSnapshot();
      const span = this.map().spanOf(asOffsetNode(element));
      if (!span) throw new Error("Rich object has no document span");
      const result = await this.requireSharedOwner().apply({
        session: this.requireSharedOwner().session,
        baseRevision: snapshot.state.revision,
        command: { type: "set-embed-layout", layout, range: { from: span.start, to: span.end } },
      });
      if (this.isDisposed()) throw this.retiredError;
      if (this.sharedView?.revision !== result.state.revision)
        throw new Error("Rich object layout presentation was superseded");
      const current = this.embedAt(span.start);
      if (!current) throw new Error("Rich layout has no presented object");
      selected = current.id;
    } else {
      this.setEmbedStyle(id, "float", layout === "inline" ? "" : layout);
      this.setEmbedStyle(
        id,
        "margin",
        layout === "left" ? "0 12px 8px 0" : layout === "right" ? "0 0 8px 12px" : "",
      );
    }
    this.setEmbedSelected(selected);
    return selected;
  }

  setEmbedStyle(id: string, prop: string, value: string): void {
    this.assertBrowserOwner();
    const el = this.embedById.get(id);
    if (!el || !(el instanceof HTMLElement || el instanceof SVGElement)) return;
    if (value) el.style.setProperty(prop, value);
    else el.style.removeProperty(prop);
  }

  /** One of the embed's own persisted attributes (FancyText's `data-text` /
   *  `data-style`). Read-only — the surface never writes one. */
  embedAttr(id: string, name: string): string | null {
    return this.embedById.get(id)?.getAttribute(name) ?? null;
  }

  private reportGeometry(): void {
    if (this.geometryHandlers.size === 0) return;
    const info = this.selectedEmbed();
    const payload = info ? { id: info.id, rect: info.rect } : null;
    for (const fn of this.geometryHandlers) fn(payload);
  }

  // ── state ──────────────────────────────────────────────────────────────
  setEditable(on: boolean): void {
    this.editable = on;
    this.editor.setAttribute("aria-readonly", String(!on));
    this.sharedInput?.setEditable(on);
    this.editor.setAttribute("contenteditable", on && !this.sharedOwned ? "true" : "false");
  }
  focus(): void {
    if (this.sharedInput) {
      this.sharedInput.focus();
      return;
    }
    this.editor.focus();
  }
  isComposing(): boolean {
    return this.sharedInput?.composing ?? this.composing;
  }

  // ── typed events ───────────────────────────────────────────────────────
  private listen(target: EventTarget, type: string, handler: (e: Event) => void): Dispose {
    target.addEventListener(type, handler);
    return () => {
      target.removeEventListener(type, handler);
    };
  }

  onInput(fn: (s: InputSample) => void): Dispose {
    this.sharedInputHandlers.add(fn);
    const off = this.listen(this.editor, "input", (e) => {
      if (this.sharedOwned) return;
      const ie = e as InputEvent;
      fn({
        inputType: typeof ie.inputType === "string" ? ie.inputType : "",
        data: typeof ie.data === "string" ? ie.data : null,
        composing: ie.isComposing,
      });
    });
    return () => {
      this.sharedInputHandlers.delete(fn);
      off();
    };
  }

  onComposition(fn: (s: CompositionSample) => void): Dispose {
    const make = (phase: CompositionSample["phase"]) => (e: Event) => {
      fn({ phase, data: (e as CompositionEvent).data });
    };
    const start = make("start");
    const update = make("update");
    const end = make("end");
    const offs = [
      this.listen(this.editor, "compositionstart", start),
      this.listen(this.editor, "compositionupdate", update),
      this.listen(this.editor, "compositionend", end),
    ];
    return () => {
      offs.forEach((off) => {
        off();
      });
    };
  }

  onPaste(fn: ((s: PasteSample) => PasteVerdict) | ((s: PasteSample) => void)): Dispose {
    this.sharedPasteHandlers.add(fn);
    const off = this.listen(this.editor, "paste", (evt) => {
      if (this.sharedOwned) return;
      const e = evt as ClipboardEvent;
      const cd = e.clipboardData;
      const verdict =
        fn({
          text: preparePastedText(cd?.getData("text/plain") ?? ""),
          html: cd?.getData("text/html") ?? "",
          shift: this.shiftHeld,
        }) ?? "default";
      if (verdict === "default") return;
      // Any non-default verdict cancels the browser's own paste, so the
      // sanitized copy can never be joined by a raw one.
      e.preventDefault();
      if (verdict === "cancel") return;
      if ("insertText" in verdict) {
        if (verdict.insertText) this.insertText(verdict.insertText);
        return;
      }
      this.insertHtml(verdict.insertHtml, undefined, verdict.policy);
    });
    return () => {
      this.sharedPasteHandlers.delete(fn);
      off();
    };
  }

  /** The presented selection, once per change. Every surface is shared-owned
   *  (the renderer attaches the owner before any listener), so the session's
   *  presentation is the only source: the browser's `selectionchange` never
   *  sees the inert projection's range. */
  onSelectionChange(fn: (s: TextSelection | null) => void): Dispose {
    return this.sharedSelection.add(fn);
  }

  /** Every click inside the editor, carrying the embed under the pointer or
   *  `null` — a program deselects on the miss. `double` is a dblclick. */
  onEmbedClick(fn: (e: (EmbedInfo & { double: boolean }) | null) => void): Dispose {
    const handle = (double: boolean) => (evt: Event) => {
      const target = (evt as MouseEvent).target as HTMLElement | null;
      const el = this.embedSelector ? target?.closest(this.embedSelector) : null;
      if (double) {
        if (!el) return;
        evt.preventDefault();
      }
      fn(el ? { ...this.infoFor(el, this.offsetOfEmbed(el)), double } : null);
    };
    const click = handle(false);
    const dbl = handle(true);
    const offs = [
      this.listen(this.editor, "click", click),
      this.listen(this.editor, "dblclick", dbl),
    ];
    return () => {
      offs.forEach((off) => {
        off();
      });
    };
  }

  /** Geometry of the SELECTED embed, re-reported whenever it moves for any
   *  reason (editor scroll, host resize, reflow) and `null` when it is
   *  deselected or leaves the document. */
  onEmbedGeometry(fn: (e: { id: string; rect: Rect } | null) => void): Dispose {
    this.geometryHandlers.add(fn);
    return () => this.geometryHandlers.delete(fn);
  }

  /** An `<a href>` activation. `true` consumes it; otherwise the desktop
   *  link handler opens it. Native navigation and embed handling are suppressed. */
  onLinkClick(fn: (href: string) => boolean): Dispose {
    const activate = (evt: Event) => {
      if (evt.type === "auxclick" && (evt as MouseEvent).button !== 1) return;
      const target = evt.target as HTMLElement | null;
      const anchor = target?.closest("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (href === null) return;
      evt.preventDefault();
      evt.stopImmediatePropagation();
      if (!fn(href)) openLink(href);
    };
    const offClick = this.listen(this.editor, "click", activate);
    const offAux = this.listen(this.editor, "auxclick", activate);
    return () => {
      offClick();
      offAux();
    };
  }

  /** The flat offset of the caret position under a client point, or null
   *  when the point is not over the editor's text. Shadow roots between the
   *  document and the editor are passed along so the hit test can see in. */
  /** The text position at a client point, or null outside the text. */
  offsetAtPoint(x: number, y: number): number | null {
    const shadowRoots: ShadowRoot[] = [];
    for (let root = this.editor.getRootNode(); root instanceof ShadowRoot; ) {
      shadowRoots.push(root);
      root = root.host.getRootNode();
    }
    const doc: CaretDocument = this.editor.ownerDocument;
    let node: Node | null = null;
    let offset = 0;
    const position = doc.caretPositionFromPoint?.(x, y, { shadowRoots });
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    } else {
      // oxlint-disable-next-line typescript/no-deprecated -- Safari caret fallback; preserve native hit testing where the replacement is absent.
      const range = doc.caretRangeFromPoint?.(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (!node || !this.editor.contains(node)) return null;
    return this.map().offsetOf(asOffsetNode(node), offset);
  }

  /** A context-menu request (right-click or the menu key) inside the editor.
   *  A press outside the current selection first moves the caret there, so the
   *  menu acts on what was clicked (as CodeEditor does). `true` means the
   *  program showed its own menu: the browser's is suppressed. */
  onContextMenu(fn: (sample: ContextMenuSample) => boolean): Dispose {
    return this.listen(this.editor, "contextmenu", (evt) => {
      const e = evt as MouseEvent;
      // A mounted receiver can precede the shared worker's first presented
      // document. Its selection is not readable yet; an early right-click
      // must not crash the desktop while that document opens.
      if (!admitRichContextMenu(this.sharedOwned, !!this.sharedOwner?.presented, e)) return;
      const target = e.target instanceof Element ? e.target : null;
      const embedEl = this.embedSelector ? target?.closest(this.embedSelector) : null;
      // A keyboard-invoked menu reports (0, 0) or the focus point; only a
      // pointer press moves the caret.
      const fromPointer = e.button === 2 || e.detail > 0 || e.clientX !== 0 || e.clientY !== 0;
      let selection = this.selection();
      let moved = false;
      if (fromPointer && !embedEl) {
        const place = richContextMenuTarget(selection, this.offsetAtPoint(e.clientX, e.clientY));
        if (place.move) {
          this.select(place.move);
          // A shared owner applies the move asynchronously; the menu reads the
          // requested caret, not the range the owner still reports.
          selection = place.selection;
          moved = true;
        }
      }
      const caret = selection ? Math.min(selection.from, selection.to) : null;
      const handled = fn({
        clientX: e.clientX,
        clientY: e.clientY,
        modifiers: { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey },
        selection,
        selectedText: moved ? "" : this.selectedText(),
        link: caret == null ? null : this.linkAt(caret),
        embed: embedEl ? this.infoFor(embedEl, this.offsetOfEmbed(embedEl)) : null,
        // The logical state: a shared owner keeps the projection itself inert
        // (contenteditable=false) while its hidden input is writable.
        editable: this.editable,
      });
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    });
  }

  onKeys(fn: (k: KeySample) => void): Dispose {
    return this.listen(this.editor, "keydown", (e) => {
      fn(keySampleFrom(e as KeyboardEvent, "down"));
    });
  }

  onBlur(fn: () => void): Dispose {
    return this.listen(this.editor, "blur", () => {
      fn();
    });
  }

  /** A document-level mousedown that landed outside the editor and outside
   *  anything matching `exemptSelector` — a program's in-editor popover
   *  dismissal. Resolution walks the COMPOSED path, because a document-level
   *  `e.target` retargets to the shadow host. */
  onOutsideClick(opts: { exemptSelector?: string }, fn: () => void): Dispose {
    return this.listen(document, "mousedown", (e) => {
      const path = (e as MouseEvent).composedPath();
      if (path.includes(this.editor)) return;
      const exempt = opts.exemptSelector;
      if (
        exempt &&
        path.some((n) => n instanceof Element && (n.matches(exempt) || n.closest(exempt)))
      ) {
        return;
      }
      fn();
    });
  }

  dispose(): void {
    const css: { highlights?: HighlightRegistry } = CSS;
    this.disposed = true;
    this.sharedView = null;
    this.mountedProjection = null;
    css.highlights?.delete(`${this.highlightName}-selection`);
    this.selectionStyle?.remove();
    this.selectionStyle = null;
    this.clearSharedHighlights();
    this.sharedInputHandlers.clear();
    this.sharedPasteHandlers.clear();
    this.sharedInput?.dispose();
    this.sharedInput = null;
    this.sharedOwner = null;
    // Shared ownership ends only here: forget the listeners and the last
    // selection told, so nothing compares against a dead session's range.
    this.sharedSelection.clear();
    for (const off of this.disposers) off();
    this.disposers.length = 0;
    this.geometryHandlers.clear();
  }
}

/** Build a `RichTextSurface` inside `host` — see the class for the contract. */
export function attachRichText(host: HTMLElement, opts: RichTextOpts): RichTextSurface {
  return new RichTextSurface(host, opts);
}

// ── helpers ──────────────────────────────────────────────────────────────

/** Per-text-node slices of an offset range — how a highlight range is painted
 *  when it straddles inline elements. */
function textSlices(
  map: OffsetMap,
  r: TextRange,
): Array<{ node: Text; start: number; end: number }> {
  const from = Math.min(r.from, r.to);
  const to = Math.max(r.from, r.to);
  const out: Array<{ node: Text; start: number; end: number }> = [];
  if (to <= from) return out;
  // Walk the range's boundary points one leaf at a time by re-resolving the
  // start each time: `pointAt` lands inside a text node, and `spanOf` tells us
  // how far that node reaches.
  let cursor = from;
  let guard = 0;
  while (cursor < to && guard++ < 10000) {
    const point = map.pointAt(cursor, "start");
    const dom = asDomNode(point.node);
    if (dom.nodeType !== 3) {
      cursor++;
      continue;
    }
    const span = map.spanOf(point.node);
    if (!span) break;
    const end = Math.min(to, span.end);
    if (end > cursor) {
      out.push({ node: dom as Text, start: cursor - span.start, end: end - span.start });
    }
    cursor = Math.max(end, cursor + 1);
  }
  return out;
}
