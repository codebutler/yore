import { EditingGeometryPending, hasLongEditorLine } from "./skia-editing-proxy.ts";
import { flagLog } from "../perf-debug.ts";
import type { EditorChrome } from "./editor-chrome-contract.ts";
import { EditorInputPending, EditorInputQueue } from "./editor-input-queue.ts";
import { EditingNavigationCancelled } from "./editing-contract.ts";
import type { EditingPointerRun } from "./editing-contract.ts";
import { editorPointerHit } from "./editor-pointer-hit.ts";
import { editorAltGr, editorKey, type EditorKeyboardPlatform } from "./editor-key.ts";
import { EditorOffsetMap } from "./editor-offset-map.ts";
import {
  SkiaEditorParagraphs,
  EditorParagraphPending,
  type EditorVisualRow,
} from "./skia-editor-paragraphs.ts";
import { editorAdjacentLine } from "./editor-adjacent-line.ts";
import { editorSelectionRects } from "./editor-selection-rects.ts";
import { EditorDragScroll } from "./editor-drag-scroll.ts";
import { CaretBlink } from "./caret-blink.ts";
import { textCaretRect, textCaretCharacter, type TextCaretStyle } from "./text-caret.ts";
import { drawTextCaret } from "./skia-text-caret.ts";
import { caretDebug } from "./caret-debug.ts";
import { EditorClicks } from "./click-sequence.ts";
import { fulfilEditingClipboard, type EditingClipboardPort } from "./editing-clipboard.ts";
import type { EditingInput, EditingPresentation, EditingRequest } from "./editing-contract.ts";
import type { SkiaApi, SkiaCanvas, SkiaPaint, InputColor } from "./skia-api.ts";
import type { Rect, ThemeColor, TextRangeState, EventModifiers } from "./types.ts";
import { skiaAt, skiaColor } from "./skia-values.ts";
import type { ParagraphTypography } from "./skia-paragraph.ts";
import {
  CODE_EDITOR_MARK_LOOK,
  CODE_EDITOR_TEST_MARK_COLORS,
  type CodeEditorTestMark,
} from "./code-editor-contract.ts";
import {
  CODE_EDITOR_PRESENTATION as EDITOR,
  codeEditorGutterWidth,
  codeEditorLineNumberWidth,
} from "./code-editor-presentation.ts";
import { FIELD_PLACEHOLDER } from "./widget-defaults.ts";
import type { SkiaText } from "./skia-text.ts";

const pendingEditorLayout = Symbol("Pending editor layout");

const TEST_MARK_COLORS = CODE_EDITOR_TEST_MARK_COLORS;

// Source characters the projection rewrites before shaping: CR (a lone one
// is the line break the session counts; one before LF draws nothing), tab
// (spaces to the next stop), and the four characters SkParagraph breaks a
// line at that the session does not — vertical tab, form feed and the
// Unicode line and paragraph separators. The DOM's `white-space: pre` keeps
// those inside their line, so Skia draws each as one blank column; shaped
// raw, a block grew taller than its newline count and the fixed-strut
// layout refused it (a binary or a form-fed text file took the desktop down).
const PROJECTED_CHARACTERS = /[\r\t\v\f\u2028\u2029]/;
type InlayHintRange = TextRangeState & { hint: EditingPresentation["inlayHints"][number] };
type ProjectedRange = TextRangeState | InlayHintRange;

const INLINE_BREAKS = new Set(["\v", "\f", "\u2028", "\u2029"]);

/** Projection only: the toolkit session supplied through execute owns text,
 * selection, composition and undo. This object owns viewport and shaping. */

const graphemes = new Intl.Segmenter();
/** Whether a key types its character: one character (a key name such as
 *  "Enter" is longer), with no Ctrl or Meta (a command chord), and Alt only
 *  on a Mac (Option types a character there; elsewhere Alt+letter types
 *  nothing) — except AltGr, Ctrl+Alt off a Mac, which types `{ } [ ] \ @ |`
 *  on many European layouts. */
function typesText(
  key: string,
  modifiers: EventModifiers,
  platform: EditorKeyboardPlatform | undefined,
): boolean {
  if (!key) return false;
  if (
    !editorAltGr(modifiers, platform) &&
    (modifiers.ctrl || modifiers.meta || (modifiers.alt && platform !== "mac"))
  )
    return false;
  const first = graphemes.segment(key)[Symbol.iterator]().next();
  return !first.done && first.value.segment === key;
}

export class SkiaEditorSurface {
  keyboardPlatform?: EditorKeyboardPlatform;
  /** The host clipboard a recognized clipboard chord reads and writes. */
  clipboard?: EditingClipboardPort;
  onHoverPosition?: (offset: number | null) => void;
  onChrome?: (chrome: EditorChrome) => void;
  readonly #inputQueue = new EditorInputQueue();
  #deferredClipboard: { action: "copy" | "cut"; consumed: boolean } | null = null;
  #replayingInput = false;
  #watchingInput = false;
  #deferLayout = false;
  #stopped = false;
  #pointerRuns: { document: string; offset: number; runs: readonly EditingPointerRun[] } | null =
    null;
  readonly #pointerSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  #pointerSegments: { document: string; segments: Intl.Segments } | null = null;
  #pendingLayout: Promise<void> | null = null;
  #requiredOffsets: readonly number[] = [];
  #navigation: {
    key: string;
    document: string;
    revision: number;
    values: NonNullable<Extract<EditingInput, { type: "key" }>["visual"]>[number][];
  } | null = null;
  readonly #layoutFailures: unknown[] = [];

  get layoutPending(): boolean {
    return this.#pendingLayout !== null || this.#inputQueue.pending;
  }

  /** A browser clipboard event must start its OS write before queued layout
   * input has produced the selected text. Native hosts keep the synchronous
   * clipboard route. */
  deferClipboard(
    action: "copy" | "cut",
    publish: (text: Promise<string>) => Promise<void>,
  ): boolean {
    if (!this.#inputQueue.pending || this.#deferredClipboard) return false;
    const accepted = this.#applyNow({ type: "read" });
    const deferred = { action, consumed: false };
    this.#deferredClipboard = deferred;
    let copiedAt: EditingPresentation | null = null;
    const result = this.#inputQueue.result(() => {
      const current = this.#applyNow({ type: "read" });
      if (
        current.session !== accepted.session ||
        current.replacementIdentity !== accepted.replacementIdentity
      )
        return null;
      const copy = this.#applyNow({ type: "copy" }).result;
      if (copy?.type !== "string") throw new Error("Editor copy did not return text");
      copiedAt = current;
      return copy.value;
    });
    const content = result.then((value) => {
      if (value === null) throw new EditingNavigationCancelled("Clipboard document replaced");
      return value;
    });
    void result
      .finally(() => {
        if (this.#deferredClipboard === deferred) this.#deferredClipboard = null;
      })
      .catch(() => {});
    void content.catch(() => {});
    let publication: Promise<void>;
    try {
      publication = publish(content);
    } catch (error) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Clipboard rejection identity is forwarded to the existing failure observer.
      publication = Promise.reject(error);
    }
    let settled = false;
    let written = false;
    const ready = publication.then(
      () => {
        settled = true;
        written = true;
      },
      (error: unknown) => {
        settled = true;
        console.warn("[skia-editor] clipboard write failed", error);
      },
    );
    if (action === "cut")
      this.dispatchInput(() => {
        // oxlint-disable-next-line typescript/only-throw-error -- Internal geometry suspension token, consumed by EditorInputQueue/pendingGeometry.
        if (!settled) throw new EditorInputPending(ready);
        if (!written || !copiedAt) return;
        const current = this.#applyNow({ type: "read" });
        if (
          current.session === copiedAt.session &&
          current.replacementIdentity === copiedAt.replacementIdentity &&
          current.state.revision === copiedAt.state.revision
        )
          this.#applyNow({ type: "cut" });
      });
    return true;
  }

  async layoutsSettled(): Promise<void> {
    while (this.#pendingLayout || this.#inputQueue.pending) {
      if (this.#pendingLayout) await this.#pendingLayout;
      await this.#inputQueue.settled();
    }
    await this.#retireLayouts(this.#shaped);
  }

  async #retireLayouts(layout: SkiaEditorParagraphs | null): Promise<void> {
    const results = await Promise.allSettled([this.#inputQueue.settled(), layout?.settled()]);
    const failures = [
      ...new Set(
        results.flatMap((result): unknown[] => {
          const reason: unknown = result.status === "rejected" ? result.reason : undefined;
          return result.status === "rejected" ? [reason] : [];
        }),
      ),
    ];
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, "Editor input and layout retirement failed");
  }

  #presentation: EditingPresentation | null = null;
  #requirePresentation(): EditingPresentation {
    if (!this.#presentation) throw new TypeError("Editor has no presentation");
    return this.#presentation;
  }
  #shaped: SkiaEditorParagraphs | null = null;
  #requireShaped(): SkiaEditorParagraphs {
    if (!this.#shaped) throw new TypeError("Editor geometry has not been prepared");
    return this.#shaped;
  }
  #paintedShaped: SkiaEditorParagraphs | null = null;
  #paintedSource = "";
  #provisional: {
    source: string;
    from: number;
    to: number;
    inserted: string;
    shape: ReturnType<SkiaText["editingLayout"]>;
  } | null = null;
  #requiredIntervals: readonly (readonly [number, number])[] = [];
  #accessibilityRows: readonly EditorVisualRow[] | null = null;
  #accessibilityLines: readonly (readonly [number, number])[] | null = null;
  #accessibilityProjection = 0;
  #hoverOffset: number | null = null;
  #shapeKey = "";
  #offsets: EditorOffsetMap | null = null;
  #original: EditorOffsetMap | null = null;
  #projectionRevision = 0;
  #rendered = "";
  #source = "";
  #lineCount = 1;
  #lines: { from: number; to: number; number: number }[] = [];
  #hintKey = "";
  #hintRanges: InlayHintRange[] = [];
  isCodeEditor = false;
  drawFoldIcon?: (canvas: SkiaCanvas, name: "chevron-right" | "chevron-down", rect: Rect) => void;
  #rangeSource: { syntax: readonly TextRangeState[]; projection: number } | null = null;
  #projectedRanges: ProjectedRange[] = [];
  #rangeColors: ThemeColor[] = [];
  #rangeRevision = 0;
  #color: InputColor | undefined;
  #foldTargets: { box: Rect; from: number }[] = [];
  #gutterTargets: { box: Rect; input: EditingInput }[] = [];
  #diagnosticTargets: { box: Rect; offset: number }[] = [];
  dispose(): void {
    this.#pointerRuns = null;
    this.#pointerSegments = null;
    this.#stopped = true;
    this.#navigation = null;
    this.#inputQueue.dispose();
    const layout = this.#shaped;
    this.retire?.(this.#retireLayouts(layout));
    this.#stopDrag();
    this.#dragScroll.dispose();
    this.#blink.dispose();
    this.#shaped?.dispose();
    this.#paintedShaped?.dispose();
    this.#paintedShaped = null;
    this.#provisional?.shape.dispose();
    this.#provisional = null;
    this.#shaped = null;
    this.#accessibilityRows = null;
    this.#accessibilityLines = null;
  }
  #left = 0;
  #top = 0;
  /** How far the text is scrolled down, in pixels: what scrolls with it
   *  (a note pad's ruled lines) follows this. */
  get scrollTop(): number {
    return this.#top;
  }
  /** How far the text is scrolled sideways, in pixels. */
  get scrollLeft(): number {
    return this.#left;
  }
  #width = 0;
  #height = 0;
  /** The document's size as its scroll bars see it, from the last draw:
   *  what a viewport the size of `box` scrolls over. Null until drawn. A
   *  wrapped document never overflows sideways. The horizontal clamp's 2px
   *  of caret room is left out, or every line within 2px of the edge would
   *  grow a bar. */
  scrollExtent: { readonly width: number; readonly height: number } | null = null;
  #reveal = true;
  #executionRevealRevision = 0;
  #dragging = false;
  readonly #dragScroll: EditorDragScroll<Rect>;
  /** A filled right-pointing triangle centred in a 16px gutter cell. */
  #drawPlay(canvas: SkiaCanvas, paint: SkiaPaint, left: number, top: number, height: number) {
    const middle = top + height / 2;
    const builder = new this.kit.PathBuilder();
    builder
      .moveTo(left + 5, middle - 5)
      .lineTo(left + 12, middle)
      .lineTo(left + 5, middle + 5)
      .close();
    const path = builder.detachAndDelete();
    try {
      paint.setAntiAlias(true);
      canvas.drawPath(path, paint);
    } finally {
      paint.setAntiAlias(false);
      path.delete();
    }
  }

  #stopDrag(): void {
    this.#dragging = false;
    this.#dragScroll.stop();
  }
  readonly #blink = new CaretBlink(() => {
    this.invalidate();
  });
  reducedMotion = false;

  box: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  caret: Rect | null = this.box;
  caretStyle: TextCaretStyle = "block";
  caretBackground: InputColor | null = null;
  style: ParagraphTypography = { family: "mono", size: 14, lineHeight: 1.4 };
  wrap = false;
  /** Where the text starts inside the box: a code editor's own margin. A
   *  text field's padding comes from its recipe, so it sets none. */
  inset: { readonly x: number; readonly y: number } = { x: 6, y: 4 };
  /** The hint an empty field shows. */
  placeholder: string | null = null;
  lineNumbers = false;
  folding = false;
  breakpoints = false;
  codeActions = false;
  /** The run gutter's marks, or null for no run gutter. */
  testMarks: readonly CodeEditorTestMark[] | null = null;
  password = false;
  readOnly = false;
  get #gutter(): number {
    return codeEditorGutterWidth({
      lineCount: this.#lineCount,
      lineNumbers: this.lineNumbers,
      diagnostics: (this.#presentation?.diagnostics.length ?? 0) > 0,
      folding: this.folding,
      breakpoints: this.breakpoints,
      testMarks: this.testMarks !== null,
      codeActions: this.codeActions,
    });
  }
  /** Fixed editor chrome outside the text area's inset focus frame. */
  get gutterWidth(): number {
    return this.#gutter;
  }
  colorFor: ((color: ThemeColor) => InputColor) | null = null;
  transparentBackground = false;

  constructor(
    readonly kit: SkiaApi,
    readonly text: SkiaText,
    readonly execute: (request: EditingRequest) => EditingPresentation,
    readonly invalidate: () => void,
    readonly retire?: (retirement: Promise<void>) => void,
    readonly prepareNavigation?: (
      session: EditingPresentation["session"],
      right: boolean,
      extend: boolean,
    ) => Promise<void>,
    readonly preparePointer?: (
      session: EditingPresentation["session"],
      offset: number,
    ) => Promise<readonly EditingPointerRun[]>,
  ) {
    this.#dragScroll = new EditorDragScroll(
      () => this.box,
      (point, dx, dy) => {
        if (!this.#dragging) return false;
        const left = this.#left,
          top = this.#top;
        this.scroll(dx, dy);
        if (left === this.#left && top === this.#top) return false;
        return this.pointer("move", point.x, point.y, false, false, false, true);
      },
    );
  }

  /** Host side effects (including clipboard writes) share this input order. */
  dispatchInput(action: () => void): boolean {
    if (this.#replayingInput) {
      action();
      return false;
    }
    const accepted = this.#applyNow({ type: "read" });
    const dispatched = this.#inputQueue.dispatch(() => {
      const current = this.#applyNow({ type: "read" });
      if (
        current.session !== accepted.session ||
        current.replacementIdentity !== accepted.replacementIdentity
      )
        return;
      const previous = this.#deferLayout;
      this.#deferLayout = true;
      this.#replayingInput = true;
      try {
        action();
      } catch (error) {
        if (this.#pendingGeometry(error) && this.#pendingLayout)
          // oxlint-disable-next-line typescript/only-throw-error -- Internal geometry suspension token, consumed by EditorInputQueue/pendingGeometry.
          throw new EditorInputPending(this.#pendingLayout);
        throw error;
      } finally {
        this.#deferLayout = previous;
        if (this.#shaped) this.#shaped.deferMissing = previous;
        this.#replayingInput = false;
      }
    });
    if (dispatched.pending && !this.#watchingInput) {
      this.#watchingInput = true;
      void this.#inputQueue.settled().then(
        () => {
          this.#watchingInput = false;
          if (!this.#stopped) this.invalidate();
        },
        (error: unknown) => {
          this.#watchingInput = false;
          if (!this.#stopped) {
            this.#layoutFailures.push(error);
            this.invalidate();
          }
        },
      );
    }
    return dispatched.pending;
  }

  apply(input: EditingInput): EditingPresentation {
    if (
      !this.#replayingInput &&
      this.#inputQueue.pending &&
      [
        "text",
        "preedit",
        "cancel-composition",
        "reconcile",
        "key",
        "pointer",
        "focus",
        "copy",
        "cut",
        "select",
        "select-ranges",
      ].includes(input.type)
    ) {
      this.dispatchInput(() => {
        this.#applyNow(input);
      });
      return { ...this.#applyNow({ type: "read" }), handled: true };
    }
    return this.#applyNow(input);
  }

  #applyNow(input: EditingInput): EditingPresentation {
    if (input.type === "preedit") this.#stopDrag();
    if (input.type === "focus" && !input.focused) {
      this.#clicks.reset();
      this.#stopDrag();
      this.#blink.enable(false);
    }
    const next = this.execute({ session: this.#presentation?.session, input });
    if (
      (!["read", "copy", "hover", "data-tip-link"].includes(input.type) &&
        (input.type !== "key" || next.handled)) ||
      (input.type === "hover" && input.offset === null)
    ) {
      this.onHoverPosition?.(null);
      this.#hoverOffset = null;
      this.#blink.reset();
    }
    if (next.revealRevision !== this.#presentation?.revealRevision && next.revealRevision)
      this.#reveal = true;
    if (this.#presentation && next.document !== this.#presentation.document) {
      this.onHoverPosition?.(null);
      this.#hoverOffset = null;
    }
    if (
      (next.changed || next.selectionChanged) &&
      !["remote", "pointer", "read"].includes(input.type)
    )
      this.#stopDrag();
    this.#presentation = next;
    if (input.type !== "read" && input.type !== "copy") {
      if (input.type === "pointer" && input.phase === "move") this.#reveal = false;
      else if (
        input.type !== "hover" &&
        (next.changed ||
          next.selectionChanged ||
          input.type === "focus" ||
          input.type === "preedit" ||
          (input.type === "pointer" && input.phase === "up"))
      )
        this.#reveal = true;
      this.invalidate();
    }
    return next;
  }

  get composing(): boolean {
    return !!this.#presentation?.state.composing;
  }

  hover(point: { x: number; y: number } | null): void {
    const contains = (box: Rect | null) =>
      box &&
      point &&
      point.x >= box.left &&
      point.x <= box.right &&
      point.y >= box.top &&
      point.y <= box.bottom;
    let offset: number | null =
      this.#diagnosticTargets.find((item) => contains(item.box))?.offset ?? null;
    if (offset === null && point && point.x >= this.box.left + this.#gutter && contains(this.box)) {
      if (!this.#queryLayout()) return;
      const layout = this.#layout(point);
      const caret = this.#requireShaped().caret(this.#toRendered(layout.hit));
      const x = point.x - this.box.left - this.inset.x - this.#gutter + this.#left;
      const y = point.y - this.box.top - this.inset.y + this.#top;
      if (Math.abs(x - caret.left) <= 12 && y >= caret.top && y <= caret.top + caret.height)
        offset = layout.hit;
    }
    if (offset === this.#hoverOffset) return;
    this.#hoverOffset = offset;
    this.onHoverPosition?.(offset);
  }

  key(key: string, modifiers: EventModifiers): EditingPresentation {
    // A character key that comes while earlier input waits (a press still
    // placing the caret while the text shapes) is left to the host: its text
    // input follows and waits in the queue in its place. Claimed here, it
    // was lost, since its turn as a key types nothing (the host's own text
    // was suppressed by the claim).
    if (!this.#replayingInput && this.#inputQueue.pending) {
      const leave = typesText(key, modifiers, this.keyboardPlatform);
      // localStorage["yore.codeEditor.inputDebug"]="1" (`[code-editor-input]`).
      flagLog(
        "yore.codeEditor.inputDebug",
        "code-editor-input",
        "waiting",
        JSON.stringify(key),
        leave ? "left to the host's text" : "queued",
      );
      if (leave) return { ...this.#applyNow({ type: "read" }), handled: false };
    }
    let result = this.#applyNow({ type: "read" });
    let prepared = false;
    let preparedRevision = -1;
    let cancelled = false;
    const isCancelled = () => cancelled;
    const pending = this.dispatchInput(() => {
      if (isCancelled()) return;
      const view = this.#applyNow({ type: "read" });
      const shortcut = editorKey(key, modifiers, this.keyboardPlatform);
      const m = shortcut.modifiers;
      if (
        (!prepared || preparedRevision !== view.state.revision) &&
        this.prepareNavigation &&
        !view.state.composing &&
        (shortcut.key === "ArrowLeft" || shortcut.key === "ArrowRight") &&
        !m.meta &&
        !m.ctrl &&
        !m.alt
      ) {
        // oxlint-disable-next-line typescript/only-throw-error -- Internal geometry suspension token, consumed by EditorInputQueue/pendingGeometry.
        throw new EditorInputPending(
          this.prepareNavigation(view.session, shortcut.key === "ArrowRight", m.shift).then(
            () => {
              prepared = true;
              preparedRevision = view.state.revision;
            },
            (error: unknown) => {
              if (!(error instanceof EditingNavigationCancelled)) throw error;
              prepared = true;
              cancelled = true;
            },
          ),
        );
      }
      if (isCancelled()) return;
      result = this.#keyReady(key, modifiers);
    });
    return pending ? { ...result, handled: true } : result;
  }

  #keyReady(key: string, modifiers: EventModifiers): EditingPresentation {
    const platform = this.keyboardPlatform;
    const shortcut = editorKey(key, modifiers, platform);
    const lineDelete =
      (modifiers.meta || modifiers.ctrl) && modifiers.shift && key.toLowerCase() === "k";
    if (
      !lineDelete &&
      ![
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "ArrowLeft",
        "ArrowRight",
        "PageUp",
        "PageDown",
      ].includes(shortcut.key) &&
      !(modifiers.meta && (key === "Backspace" || key === "Delete"))
    ) {
      const presentation = this.apply({ type: "key", key, modifiers, platform });
      if (presentation.clipboard) {
        const deferred = this.#deferredClipboard;
        if (deferred && !deferred.consumed && deferred.action === presentation.clipboard.action)
          deferred.consumed = true;
        else {
          if (!this.clipboard)
            throw new Error("Editing clipboard requires a host clipboard service");
          fulfilEditingClipboard(presentation.clipboard, this.clipboard, (input) =>
            this.apply(input),
          );
        }
      }
      return presentation;
    }
    const { view } = this.#layout();
    const shaped = this.#requireShaped();
    const hit = (x: number, y: number) =>
      this.#sourceOffset(shaped.hit(x, y)) ?? view.document.length;
    const geometry = (selection: EditingPresentation["selections"][number], index: number) => {
      const caret = shaped.caret(this.#toRendered(selection.focus), selection.bidi?.association);
      const x = view.preferredVisualX?.[index] ?? caret.left;
      const center = caret.top + caret.height / 2;
      const adjacent = (down: boolean) => {
        const line = editorAdjacentLine(view.document, selection.focus, down);
        if (!line) return null;
        const row = shaped.caret(this.#toRendered(line.probe));
        return Math.max(line.start, Math.min(line.end, hit(x, row.top + row.height / 2)));
      };
      return {
        ...(lineDelete || (modifiers.alt && (modifiers.meta || modifiers.ctrl))
          ? { cursorAbove: adjacent(false), cursorBelow: adjacent(true) }
          : {}),
        x,
        up: hit(x, center - caret.height),
        down: hit(x, center + caret.height),
        start: hit(0, center),
        end: hit(shaped.width + 1, center),
        pageUp: hit(x, center - Math.max(caret.height, this.box.height - caret.height)),
        pageDown: hit(x, center + Math.max(caret.height, this.box.height - caret.height)),
      };
    };
    // Navigation can reach unmeasured wrapped blocks. Resolve all of its
    // candidate geometry before applying a command, then repeat if measuring
    // those blocks shifted an earlier caret.
    const navigationKey = JSON.stringify([
      key,
      modifiers,
      view.selections,
      view.preferredVisualX,
      this.#shapeKey,
      this.box.height,
    ]);
    if (
      !this.#navigation ||
      this.#navigation.key !== navigationKey ||
      this.#navigation.document !== view.document ||
      this.#navigation.revision !== shaped.revision
    )
      this.#navigation = {
        key: navigationKey,
        document: view.document,
        revision: shaped.revision,
        values: [],
      };
    const navigation = this.#navigation;
    for (;;) {
      while (navigation.values.length < view.selections.length) {
        const index = navigation.values.length;
        navigation.values.push(
          geometry(skiaAt(view.selections, index, "Editing selection"), index),
        );
      }
      if (navigation.revision === shaped.revision) break;
      navigation.revision = shaped.revision;
      navigation.values = [];
    }
    const visual = navigation.values;
    this.#navigation = null;
    return this.apply({ type: "key", key, modifiers, visual, platform });
  }

  #toRendered(offset: number): number {
    return this.#offsets ? this.#offsets.requiredAt(offset) : offset;
  }
  #sourceOffset(offset: number): number | undefined {
    return this.#original ? this.#original.at(offset) : offset;
  }
  #toSource(offset: number): number {
    return this.#original ? this.#original.requiredAt(offset) : offset;
  }

  #pendingGeometry(error: unknown): boolean {
    if (error instanceof EditingGeometryPending) {
      const pending = error.ready;
      this.#pendingLayout = pending;
      void pending.finally(() => {
        if (this.#pendingLayout === pending) this.#pendingLayout = null;
        if (!this.#stopped) this.invalidate();
      });
      return true;
    }
    if (error === pendingEditorLayout) return true;
    if (error instanceof EditorParagraphPending && error.owner === this.#shaped)
      return !this.#prepareGeometry(error.owner, [], [error.offset]);
    return false;
  }

  #queryLayout(): boolean {
    const previous = this.#deferLayout;
    this.#deferLayout = true;
    try {
      this.#layout();
      return true;
    } catch (error) {
      if (this.#pendingGeometry(error)) {
        this.caret = null;
        return false;
      }
      throw error;
    } finally {
      this.#deferLayout = previous;
      if (this.#shaped) this.#shaped.deferMissing = previous;
    }
  }

  #prepareGeometry(
    shaped: SkiaEditorParagraphs,
    offsets: readonly number[],
    shapeOffsets: readonly number[] = [],
  ): boolean {
    offsets = [...new Set([...this.#requiredOffsets, ...offsets])];
    if (
      !shaped.requiresAsync(
        this.#top - this.inset.y,
        this.#top + this.box.height,
        offsets,
        shapeOffsets,
      )
    )
      return true;
    if (!this.#pendingLayout) {
      const top = this.#top;
      const shapeKey = this.#shapeKey;
      const pending = shaped
        .prepareAsync(
          top - this.inset.y,
          top + this.box.height,
          offsets,
          shapeOffsets,
          this.#requiredIntervals,
        )
        .then((nextTop) => {
          if (
            !this.#stopped &&
            this.#shaped === shaped &&
            this.#shapeKey === shapeKey &&
            this.#top === top &&
            nextTop !== null
          )
            this.#top = nextTop + this.inset.y;
        });
      this.#pendingLayout = pending;
      void pending.then(
        () => {
          if (this.#pendingLayout === pending) this.#pendingLayout = null;
          if (!this.#stopped) this.invalidate();
        },
        (error: unknown) => {
          if (this.#pendingLayout === pending) this.#pendingLayout = null;
          if (!this.#stopped) {
            this.#layoutFailures.push(error);
            this.invalidate();
          }
        },
      );
    }
    return false;
  }

  /** Advance exact visual-line indexing one block per host publication. The
   * OS sees source UTF-16 ranges, never offsets into inserted display text. */
  accessibilityLines(_field: "document", _value: string) {
    if (!this.#queryLayout()) return null;
    const shaped = this.#requireShaped();
    const nextOffset = shaped.nextUnmeasuredOffset;
    if (nextOffset !== null && !this.#prepareGeometry(shaped, [], [nextOffset])) return null;
    const next = shaped.measureRows(this.#top);
    if (next.top !== this.#top) {
      this.#top = next.top;
      this.invalidate();
    }
    const rows = shaped.measuredRows;
    if (!rows) return null;
    if (
      rows !== this.#accessibilityRows ||
      this.#accessibilityProjection !== this.#projectionRevision
    ) {
      this.#accessibilityRows = rows;
      this.#accessibilityProjection = this.#projectionRevision;
      this.#accessibilityLines = rows.map(
        (row) => [this.#toSource(row.from), this.#toSource(row.to)] as const,
      );
    }
    return this.#accessibilityLines;
  }

  accessibilityFrame(_field: "document", value: string, start: number, end: number): Rect | null {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > value.length
    )
      return null;
    let frame: { left: number; top: number; width: number; height: number } | null;
    let left: number, top: number;
    if (!this.#queryLayout()) return null;
    if (
      !this.#prepareGeometry(
        this.#requireShaped(),
        [],
        [this.#toRendered(start), this.#toRendered(end)],
      )
    )
      return null;
    frame = this.#requireShaped().rangeFrame(this.#toRendered(start), this.#toRendered(end));
    left = this.box.left + this.inset.x + this.#gutter - this.#left;
    top = this.box.top + this.inset.y - this.#top;
    if (!frame) return null;
    return {
      left: left + frame.left,
      top: top + frame.top,
      right: left + frame.left + frame.width,
      bottom: top + frame.top + frame.height,
      width: frame.width,
      height: frame.height,
    };
  }

  accessibilityRangeAt(
    _field: "document",
    value: string,
    x: number,
    y: number,
  ): { start: number; end: number } | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (
      x < this.box.left + this.inset.x + this.#gutter ||
      x >= this.box.right ||
      y < this.box.top ||
      y >= this.box.bottom
    )
      return null;
    if (!this.#queryLayout()) return null;
    const range = this.#requireShaped().hitRange(
      x - this.box.left - this.inset.x - this.#gutter + this.#left,
      y - this.box.top - this.inset.y + this.#top,
    );
    if (!range || this.#hintRanges.some((hint) => range.start < hint.end && range.end > hint.start))
      return null;
    const start = this.#sourceOffset(range.start);
    const mappedEnd = this.#sourceOffset(range.end);
    if (start === undefined || mappedEnd === undefined) return null;
    // Several displayed spaces can represent a single source tab.
    const end = Math.min(value.length, Math.max(start + 1, mappedEnd));
    return end > start ? { start, end } : null;
  }

  #layout(point?: { x: number; y: number }, canvas?: SkiaCanvas, color?: InputColor) {
    const view = this.apply({ type: "read" });
    const source = view.state.text;
    const hintKey = JSON.stringify([view.inlayHints, view.hiddenFolds, this.password]);
    if (source !== this.#source || hintKey !== this.#hintKey || this.#projectionRevision === 0) {
      this.#hintKey = hintKey;
      this.#hintRanges = [];
      const hints = new Map<number, EditingPresentation["inlayHints"][number][]>();
      for (const hint of view.inlayHints) {
        const labels = hints.get(hint.offset) ?? [];
        labels.push(hint);
        hints.set(hint.offset, labels);
      }
      this.#source = source;
      this.#lines = [];
      let from = 0,
        number = 1;
      while (from <= source.length) {
        const newline = source.indexOf("\n", from);
        const to = newline < 0 ? source.length + 1 : newline + 1;
        if (!view.hiddenFolds.some((fold) => from > fold.from && from < fold.to))
          this.#lines.push({ from, to, number });
        if (newline < 0) break;
        from = to;
        number++;
      }
      this.#lineCount = number;
      this.#projectionRevision++;
      if (
        !this.password &&
        hints.size === 0 &&
        view.hiddenFolds.length === 0 &&
        !PROJECTED_CHARACTERS.test(source)
      ) {
        // An unchanged projection has identity offsets. Avoid copying every
        // UTF-16 unit into two number arrays just to represent that identity.
        this.#offsets = null;
        this.#original = null;
        this.#rendered = source;
      } else {
        let text = "";
        const offsets = new EditorOffsetMap();
        const original = new EditorOffsetMap();
        const boundaries = [
          ...new Set([
            ...hints.keys(),
            ...view.hiddenFolds.map((fold) => fold.from),
            source.length,
          ]),
        ].sort((a, b) => a - b);
        let boundary = 0;
        const special = new RegExp(PROJECTED_CHARACTERS.source, "g");
        let nextSpecial = this.password
          ? source.length
          : (special.exec(source)?.index ?? source.length);
        let column = 0;
        for (let i = 0; i <= source.length; i++) {
          const fold = view.hiddenFolds.find((fold) => fold.from === i);
          if (fold) {
            offsets.append(text.length, fold.to - fold.from, 0);
            original.push(fold.from);
            text += "…";
            column++;
            i = fold.to - 1;
            continue;
          }
          for (const inlineHint of hints.get(i) ?? []) {
            const hint = inlineHint.label + " ";
            const start = text.length;
            original.append(i, hint.length, 0);
            text += hint;
            this.#hintRanges.push({
              hint: inlineHint,
              start,
              end: text.length,
              format: {
                opacity: CODE_EDITOR_MARK_LOOK.inlayOpacity,
                background: CODE_EDITOR_MARK_LOOK.inlayBackground,
              },
            });
          }
          for (;;) {
            const boundaryOffset = boundaries[boundary];
            if (boundaryOffset === undefined || boundaryOffset > i) break;
            boundary++;
          }
          const sourceCharacter = source[i];
          if (
            i < source.length &&
            sourceCharacter !== undefined &&
            (this.password || !PROJECTED_CHARACTERS.test(sourceCharacter))
          ) {
            if (nextSpecial < i) {
              special.lastIndex = i;
              nextSpecial = special.exec(source)?.index ?? source.length;
            }
            const end = Math.min(boundaries[boundary] ?? source.length, nextSpecial);
            const chunk = this.password ? "•".repeat(end - i) : source.slice(i, end);
            offsets.append(text.length, chunk.length, 1);
            original.append(i, chunk.length, 1);
            text += chunk;
            const newline = chunk.lastIndexOf("\n");
            column = newline < 0 ? column + chunk.length : chunk.length - newline - 1;
            i = end - 1;
            continue;
          }
          offsets.push(text.length);
          if (i === source.length) break;
          const c = sourceCharacter;
          if (c === undefined)
            throw new RangeError("Editor source ended before its declared length");
          let rendered = this.password ? "•" : c;
          if (!this.password && c === "\r" && source[i + 1] === "\n") rendered = "";
          else if (!this.password && c === "\r") rendered = "\n";
          else if (!this.password && c === "\t") rendered = " ".repeat(4 - (column % 4));
          else if (!this.password && INLINE_BREAKS.has(c)) rendered = " ";
          original.append(i, rendered.length, 0);
          text += rendered;
          column = rendered === "\n" ? 0 : column + rendered.length;
        }
        original.push(source.length);
        this.#offsets = offsets;
        this.#original = original;
        this.#rendered = text;
      }
    }
    if (color) this.#color = color;
    const width = Math.max(1, this.box.width - 2 * this.inset.x - this.#gutter);
    if (
      this.#rangeSource?.syntax !== view.syntax ||
      this.#rangeSource.projection !== this.#projectionRevision
    ) {
      let hintIndex = 0;
      const ranges = view.syntax.flatMap((r) => {
        const end = this.#toRendered(r.end);
        let start = this.#toRendered(r.start);
        const pieces: ProjectedRange[] = [];
        while (
          hintIndex < this.#hintRanges.length &&
          skiaAt(this.#hintRanges, hintIndex, "Inline hint range").end <= start
        )
          hintIndex++;
        for (
          let i = hintIndex;
          i < this.#hintRanges.length &&
          skiaAt(this.#hintRanges, i, "Inline hint range").start < end;
          i++
        ) {
          const hint = skiaAt(this.#hintRanges, i, "Inline hint range");
          if (hint.start > start) pieces.push({ ...r, start, end: hint.start });
          start = hint.end;
        }
        if (end > start) pieces.push({ ...r, start, end });
        return pieces;
      });
      ranges.push(...this.#hintRanges);
      ranges.sort((a, b) => a.start - b.start);
      const colors = new Map<string, ThemeColor>();
      for (const range of ranges)
        for (const color of [range.format.foreground, range.format.background])
          if (color) colors.set(JSON.stringify(color), color);
      this.#projectedRanges = ranges;
      this.#rangeColors = [...colors.values()];
      this.#rangeSource = { syntax: view.syntax, projection: this.#projectionRevision };
      this.#rangeRevision++;
    }
    const ranges = this.#projectedRanges;
    const palette = this.#rangeColors.map((color) => this.colorFor?.(color));
    const key = JSON.stringify([
      this.#rangeRevision,
      // A face change (the system monospace choice) reshapes the same text.
      this.text.fontRevision,
      this.style,
      this.wrap,
      width,
      this.#color,
      palette,
    ]);
    if (!this.#shaped || this.#shapeKey !== key) {
      const deferred = this.text.canDeferEditing(this.#rendered);
      const previous = this.#shaped;
      const next =
        (deferred && hasLongEditorLine(this.#rendered)) || this.#paintedShaped === previous
          ? new SkiaEditorParagraphs()
          : (previous ?? new SkiaEditorParagraphs());
      if (previous && previous !== next && previous !== this.#paintedShaped) previous.dispose();
      next.deferMissing = this.#deferLayout;
      next.update(
        this.#rendered,
        ranges,
        JSON.stringify([
          this.text.fontRevision,
          this.style,
          this.wrap,
          width,
          this.#color,
          palette,
        ]),
        (value, ranges) =>
          this.text.editingLayout(
            value,
            { ...this.style, nowrap: !this.wrap },
            width,
            this.#color,
            { state: { text: value + "\u200b", ranges, links: [] } },
            {
              color: (value) => this.colorFor?.(value) ?? this.#color ?? this.kit.BLACK,
              icon: () => {},
            },
          ),
        // Alignment uses the paragraph's full intrinsic width, and enlarged
        // runs change its strut policy. Such paragraphs cannot be split with
        // independently measured block geometry.
        (!this.style.align || this.style.align === "left") &&
          !ranges.some((range) => (range.format.scale ?? 1) > 1),
        !this.style.vertical &&
          (typeof this.style.lineHeight === "number" ||
            (typeof this.style.lineHeight === "object" && this.style.lineHeight.unit === "px"))
          ? this.wrap
            ? "wrapped"
            : true
          : false,
        deferred && !this.style.vertical
          ? (value, ranges, signal) =>
              this.text.deferredEditingLayout(this.invalidate, {
                value: value,
                style: { ...this.style, nowrap: !this.wrap },
                width: width,
                color: this.#color,
                styled: { state: { text: value + "\u200b", ranges, links: [] } },
                paint: {
                  color: (value) => this.colorFor?.(value) ?? this.#color ?? this.kit.BLACK,
                  icon: () => {},
                },
                signal: signal,
              })
          : null,
      );
      this.#shaped = next;
      this.#shapeKey = key;
    }
    const shaped = this.#shaped;
    shaped.deferMissing = this.#deferLayout;
    const projection = this.#offsets;
    const offsets = (offset: number) => (projection ? projection.requiredAt(offset) : offset);
    // Resolve lazily: draw may reveal the caret and move the viewport after
    // measuring it. Input hit tests do not need any selection rectangles.
    const visible = () =>
      shaped.viewportRange(this.#top - this.inset.y, this.#top + this.box.height);
    const range = (a: number, b: number) => {
      const viewport = visible();
      return shaped.ranges(
        Math.max(viewport.from, offsets(Math.min(a, b))),
        Math.min(viewport.to, offsets(Math.max(a, b))),
      );
    };
    const selections = view.state.composing ? [view.state.selection] : view.selections;
    const requiredOffsets = (this.#requiredOffsets = [
      ...selections.flatMap((selection) => [offsets(selection.focus), offsets(selection.anchor)]),
      offsets(view.state.selection.focus),
      ...view.remoteSelections.map((selection) =>
        offsets(Math.min(source.length, selection.focus)),
      ),
      ...(view.revealOffset == null ? [] : [offsets(view.revealOffset)]),
      ...(view.executionReveal ? [offsets(view.executionReveal.offset)] : []),
      ...(view.signatureHelp ? [offsets(view.signatureHelp.offset)] : []),
      ...(view.dataTip ? [offsets(view.dataTip.offset)] : []),
    ]);
    this.#requiredIntervals = selections
      .filter((s) => s.anchor !== s.focus)
      .map(
        (s) =>
          [offsets(Math.min(s.anchor, s.focus)), offsets(Math.max(s.anchor, s.focus))] as const,
      );
    shaped.prefetch(requiredOffsets, this.#requiredIntervals);
    if (this.#deferLayout && !this.#prepareGeometry(shaped, requiredOffsets))
      // oxlint-disable-next-line typescript/only-throw-error -- Internal geometry suspension token, consumed by EditorInputQueue/pendingGeometry.
      throw pendingEditorLayout;
    this.#top =
      shaped.prepare(this.#top - this.inset.y, this.#top + this.box.height, requiredOffsets) +
      this.inset.y;
    const selectionRects = (anchor: number, focus: number) => {
      const viewport = visible();
      const from = Math.max(Math.min(anchor, focus), this.#toSource(viewport.from));
      const to = Math.min(Math.max(anchor, focus), this.#toSource(viewport.to));
      if (from >= to) return [];
      return editorSelectionRects(
        source,
        from,
        to,
        range(from, to),
        (offset) => shaped.caret(offsets(offset)),
        width + this.#left,
        (at) => view.hiddenFolds.some((fold) => at > fold.from && at < fold.to),
      );
    };
    const carets = selections.map((s) => shaped.caret(offsets(s.focus), s.bidi?.association));
    const caret = shaped.caret(
      offsets(view.state.selection.focus),
      view.state.selection.bidi?.association,
    );
    const remote = view.remoteSelections.map((selection) => {
      const anchor = Math.min(source.length, selection.anchor),
        focus = Math.min(source.length, selection.focus);
      return {
        ...selection,
        get ranges() {
          return selectionRects(anchor, focus);
        },
        caret: shaped.caret(offsets(focus)),
      };
    });
    const hit = point
      ? shaped.hit(
          point.x - this.box.left - this.inset.x - this.#gutter + this.#left,
          point.y - this.box.top - this.inset.y + this.#top,
        )
      : offsets(view.state.selection.focus);
    if (canvas) {
      const x = this.box.left + this.inset.x + this.#gutter - this.#left;
      const y = this.box.top + this.inset.y - this.#top;
      const painted = shaped.draw(canvas, x, y, this.#top, this.#top + this.box.height);
      if (!painted && this.#paintedShaped && this.#paintedShaped !== shaped)
        this.#paintedShaped.draw(canvas, x, y, this.#top, this.#top + this.box.height, true);
      if (painted) {
        if (this.#paintedShaped !== shaped) this.#paintedShaped?.dispose();
        this.#paintedShaped =
          this.text.canDeferEditing(this.#rendered) && hasLongEditorLine(this.#rendered)
            ? shaped
            : null;
        this.#paintedSource = this.#rendered;
        this.#provisional?.shape.dispose();
        this.#provisional = null;
      }
    }
    return {
      width: shaped.width,
      height: shaped.height,
      caret,
      carets,
      remote,
      get bookmarks() {
        const viewport = visible();
        return view.bookmarks
          .map((offset) => offsets(Math.min(offset, source.length)))
          .filter(
            (offset) =>
              offset >= viewport.from &&
              (offset < viewport.to || offset === offsets(source.length)),
          )
          .map((offset) => shaped.row(offset));
      },
      get ranges() {
        return selections.flatMap((s) => selectionRects(s.anchor, s.focus));
      },
      hit: this.#sourceOffset(hit) ?? source.length,
      inlineHint: this.#hintRanges.find((range) => hit >= range.start && hit < range.end)?.hint,
      atomicHit:
        this.#hintRanges.some((range) => hit >= range.start && hit < range.end) ||
        view.hiddenFolds.some((fold) => this.#sourceOffset(hit) === fold.from),
      view,
      range,
    };
  }

  readonly #clicks = new EditorClicks();

  pointer(
    type: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    shift: boolean,
    add = false,
    rectangular = false,
    scrolling = false,
  ): boolean {
    let handled = false;
    const pending = this.dispatchInput(() => {
      handled = this.#pointerReady(type, x, y, shift, add, rectangular, scrolling);
    });
    return pending || handled;
  }

  #pointerReady(
    type: "down" | "move" | "up" | "cancel",
    x: number,
    y: number,
    shift: boolean,
    add = false,
    rectangular = false,
    scrolling = false,
  ): boolean {
    if (type === "up" || type === "cancel") this.#stopDrag();
    if (type === "down") {
      this.#stopDrag();
    }
    if (type === "down") {
      const gutter = this.#gutterTargets.find(
        ({ box }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
      if (gutter) {
        this.apply(gutter.input);
        return true;
      }
      const fold = this.#foldTargets.find(
        ({ box }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
      if (fold) {
        this.apply({ type: "fold", from: fold.from });
        return true;
      }
    }
    if (type === "down") this.#dragging = true;
    if (type === "move" && this.#dragging) {
      if (!scrolling) this.#dragScroll.update({ x, y });
      x = Math.max(this.box.left + 1, Math.min(this.box.right - 1, x));
      y = Math.max(this.box.top + 1, Math.min(this.box.bottom - 1, y));
    }
    const pointerLayout = type === "up" || type === "cancel" ? null : this.#layout({ x, y });
    let hit = pointerLayout?.hit ?? 0;
    let bidi: Extract<EditingInput, { type: "pointer" }>["bidi"];
    if (
      (type === "down" || type === "move") &&
      this.preparePointer &&
      !this.composing &&
      !pointerLayout?.atomicHit
    ) {
      const view = this.#requirePresentation();
      const cached = this.#pointerRuns;
      if (
        !cached ||
        cached.document !== view.document ||
        (cached.offset !== hit && !cached.runs.some((run) => run.from < hit && hit < run.to))
      ) {
        const offset = hit;
        // oxlint-disable-next-line typescript/only-throw-error -- Internal geometry suspension token, consumed by EditorInputQueue/pendingGeometry.
        throw new EditorInputPending(
          this.preparePointer(view.session, offset).then(
            (runs) => {
              this.#pointerRuns = { document: view.document, offset, runs };
            },
            (error: unknown) => {
              if (!(error instanceof EditingNavigationCancelled)) throw error;
              this.#pointerRuns = null;
            },
          ),
        );
      }
      if (this.#pointerSegments?.document !== view.document)
        this.#pointerSegments = {
          document: view.document,
          segments: this.#pointerSegmenter.segment(view.document),
        };
      const refined = editorPointerHit(
        cached.runs,
        x - this.box.left - this.inset.x - this.#gutter + this.#left,
        y - this.box.top - this.inset.y + this.#top,
        (at, association) => {
          const caret = this.#requireShaped().caret(this.#toRendered(at), association);
          return { ...caret, bottom: caret.top + caret.height };
        },
        (at) => {
          if (at === view.document.length) return [at];
          const segments = this.#pointerSegments;
          if (!segments) throw new TypeError("Editor pointer segments are not prepared");
          const segment = segments.segments.containing(at);
          return segment ? [segment.index, segment.index + segment.segment.length] : [at];
        },
      );
      hit = refined.offset;
      bidi = refined.bidi;
    }
    let extraColumns = 0;
    if (type === "down" || type === "move") {
      const source = this.#source;
      if (hit === source.length || source[hit] === "\r" || source[hit] === "\n") {
        const caret = this.#requireShaped().caret(this.#toRendered(hit));
        const distance = x - this.box.left - this.inset.x - this.#gutter + this.#left - caret.left;
        if (distance > 0)
          extraColumns = Math.round(distance / this.text.measure("0", this.style).width);
      }
    }
    const clicks = type === "down" ? this.#clicks.press(x, y, performance.now()) : 1;
    if (clicks === 2 && pointerLayout?.inlineHint?.insert !== undefined) {
      this.#stopDrag();
      return this.apply({
        type: "accept-inlay",
        document: pointerLayout.view.document,
        hint: pointerLayout.inlineHint,
      }).handled;
    }
    if (type === "cancel") this.#clicks.reset();
    return this.apply({
      type: "pointer",
      phase: type,
      offset: hit,
      bidi,
      extend: shift,
      add,
      clicks,
      rectangular,
      extraColumns,
    }).handled;
  }

  scroll(x: number, y: number): void {
    this.scrollTo(this.#left + x, this.#top + y);
  }

  /** Scrolls to an offset (a scroll bar's thumb, track or arrows). */
  scrollTo(left: number, top: number): void {
    this.#left = left;
    this.#top = top;
    this.#clampScroll();
    this.#reveal = false;
    this.invalidate();
  }

  #clampScroll(): void {
    this.#left = Math.max(
      0,
      Math.min(
        Math.max(
          0,
          this.#width -
            this.box.width +
            this.#gutter +
            2 * this.inset.x +
            this.#caretWidth(this.#source.length) +
            1,
        ),
        this.#left,
      ),
    );
    this.#top = Math.max(
      0,
      Math.min(Math.max(0, this.#height - this.box.height + 2 * this.inset.y), this.#top),
    );
  }

  draw(
    canvas: SkiaCanvas,
    box: Rect,
    color: InputColor,
    selectionColor: InputColor,
    focused: boolean,
  ): void {
    if (this.#layoutFailures.length) throw this.#layoutFailures.shift();
    const previous = this.#deferLayout;
    this.#deferLayout = true;
    try {
      this.#drawReady(canvas, box, color, selectionColor, focused);
    } catch (error) {
      if (!this.#pendingGeometry(error)) throw error;
      // Retain the last painted text through edits, geometry queries and tile
      // upload. Input continues to wait for exact current-document geometry.
      this.caret = null;
      this.#foldTargets = [];
      this.#gutterTargets = [];
      this.#diagnosticTargets = [];
      if (this.#paintedShaped) {
        canvas.save();
        try {
          canvas.clipRect(
            this.kit.LTRBRect(box.left, box.top, box.right, box.bottom),
            this.kit.ClipOp.Intersect,
            true,
          );
          if (!this.#drawProvisional(canvas, box, color, selectionColor, focused))
            this.#paintedShaped.draw(
              canvas,
              box.left + this.inset.x + this.#gutter - this.#left,
              box.top + this.inset.y - this.#top,
              this.#top,
              this.#top + box.height,
              true,
            );
        } finally {
          canvas.restore();
        }
        return;
      }
      const paint = new this.kit.Paint();
      try {
        paint.setColor(color);
        this.text.draw(
          canvas,
          "Preparing text…",
          { family: "ui", size: 12 },
          box.left + this.inset.x,
          box.top + this.inset.y,
          Math.max(1, box.width - 2 * this.inset.x),
          paint,
        );
      } finally {
        paint.delete();
      }
    } finally {
      this.#deferLayout = previous;
      if (this.#shaped) this.#shaped.deferMissing = previous;
    }
  }

  /** Preserve the advance of the blank cell used at spaces, tabs and EOL. */
  #caretWidth(offset: number): number {
    return this.caretStyle === "bar"
      ? 1
      : Math.max(
          1,
          this.text.measure(textCaretCharacter(this.#source, offset), {
            ...this.style,
            pre: true,
          }).width,
        );
  }

  #caretShape(caret: Pick<Rect, "left" | "top" | "height">, offset: number): Rect {
    const width = this.#caretWidth(offset);
    const shape = textCaretRect(
      caret,
      this.caretStyle,
      width,
      typeof this.style.size === "number" ? this.style.size : undefined,
    );
    caretDebug("skia", {
      offset,
      character: textCaretCharacter(this.#source, offset),
      width,
      caret,
      shape,
      font: this.style,
    });
    return shape;
  }

  /** A small, unwrapped ASCII edit can reuse the old paragraph's advances.
   * This is paint/IME geometry only; navigation and hit tests still replay
   * against the current worker layout. Bidi, wrapping and projections keep
   * stale text until their exact layout arrives. */
  #drawProvisional(
    canvas: SkiaCanvas,
    box: Rect,
    color: InputColor,
    selectionColor: InputColor,
    focused: boolean,
  ): boolean {
    const old = this.#paintedShaped;
    if (
      !old ||
      this.wrap ||
      this.#offsets ||
      this.#rendered !== this.#source ||
      this.#rendered === this.#paintedSource
    )
      return false;
    if (this.#provisional?.source !== this.#rendered) {
      this.#provisional?.shape.dispose();
      this.#provisional = null;
      if (/[^\x20-\x7e]/.test(this.#rendered) || /[^\x20-\x7e]/.test(this.#paintedSource))
        return false;
      const before = this.#paintedSource,
        after = this.#rendered;
      let from = 0,
        to = before.length,
        end = after.length;
      while (from < to && from < end && before[from] === after[from]) from++;
      while (to > from && end > from && before[to - 1] === after[end - 1]) {
        to--;
        end--;
      }
      if (end - from > 256 || to - from > 256) return false;
      const inserted = after.slice(from, end);
      this.#provisional = {
        source: after,
        from,
        to,
        inserted,
        shape: this.text.editingLayout(inserted, { ...this.style, nowrap: true }, box.width, color),
      };
    }
    const edit = this.#provisional;
    const selection = this.#requirePresentation().state.selection;
    const mapped = (at: number) =>
      at < edit.from
        ? at
        : at <= edit.from + edit.inserted.length
          ? edit.from
          : at - edit.inserted.length + edit.to - edit.from;
    old.prefetch([edit.from, edit.to, mapped(selection.focus), mapped(selection.anchor)]);
    try {
      const start = old.caret(edit.from),
        end = old.caret(edit.to);
      const advance = edit.shape.caret(edit.inserted.length).left;
      const delta = advance - (end.left - start.left);
      const position = (at: number) => {
        if (at >= edit.from && at <= edit.from + edit.inserted.length)
          return { ...start, left: start.left + edit.shape.caret(at - edit.from).left };
        const caret = old.caret(mapped(at));
        return { ...caret, left: caret.left + (at > edit.from ? delta : 0) };
      };
      const caret = position(selection.focus),
        anchor = position(selection.anchor);
      if (this.#reveal)
        this.#left = Math.max(
          0,
          Math.max(
            caret.left +
              this.#caretWidth(selection.focus) +
              1 -
              (box.width - 2 * this.inset.x - this.#gutter),
            Math.min(this.#left, caret.left),
          ),
        );
      const x = box.left + this.inset.x + this.#gutter - this.#left,
        y = box.top + this.inset.y - this.#top;
      const paint = new this.kit.Paint();
      try {
        if (selection.anchor !== selection.focus) {
          paint.setColor(selectionColor);
          canvas.drawRect(
            this.kit.XYWHRect(
              x + Math.min(anchor.left, caret.left),
              y + caret.top,
              Math.abs(anchor.left - caret.left),
              caret.height,
            ),
            paint,
          );
        }
        const drawText = () => {
          canvas.save();
          try {
            canvas.clipRect(
              this.kit.LTRBRect(box.left, box.top, x + start.left, box.bottom),
              this.kit.ClipOp.Intersect,
              true,
            );
            old.draw(canvas, x, y, this.#top, this.#top + box.height, true);
          } finally {
            canvas.restore();
          }
          canvas.save();
          try {
            canvas.clipRect(
              this.kit.LTRBRect(x + start.left + advance, box.top, box.right, box.bottom),
              this.kit.ClipOp.Intersect,
              true,
            );
            old.draw(canvas, x + delta, y, this.#top, this.#top + box.height, true);
          } finally {
            canvas.restore();
          }
          edit.shape.draw(canvas, x + start.left, y + start.top);
        };
        drawText();
        this.caret = {
          left: x + caret.left,
          top: y + caret.top,
          right: x + caret.left + 1,
          bottom: y + caret.top + caret.height,
          width: 1,
          height: caret.height,
        };
        if (focused && this.#blink.visible) {
          const shape = this.#caretShape(this.caret, selection.focus);
          drawTextCaret(
            this.kit,
            canvas,
            paint,
            shape,
            this.caretStyle,
            color,
            this.caretBackground ?? this.kit.WHITE,
            drawText,
          );
        }
      } finally {
        paint.delete();
      }
      return true;
    } catch (error) {
      if (!(error instanceof EditingGeometryPending)) throw error;
      void error.ready.then(() => {
        if (!this.#stopped) this.invalidate();
      });
      return false;
    }
  }

  #drawReady(
    canvas: SkiaCanvas,
    box: Rect,
    color: InputColor,
    selectionColor: InputColor,
    focused: boolean,
  ): void {
    this.#blink.enable(focused && !this.composing && !this.reducedMotion);
    this.apply({ type: "read" });
    this.box = box;
    if (box.width <= 0 || box.height <= 0) return;
    let geometry = this.#layout(undefined, undefined, color);
    const execution = geometry.view.executionReveal;
    const executionReveal = execution && execution.revision !== this.#executionRevealRevision;
    const reveal = this.#reveal;
    for (;;) {
      const revision = this.#requireShaped().revision;
      if (executionReveal) {
        this.#executionRevealRevision = execution.revision;
        const marker = this.#requireShaped().caret(this.#toRendered(execution.offset));
        this.#top = Math.max(
          0,
          marker.top + marker.height / 2 - (box.height - 2 * this.inset.y) / 2,
        );
        this.#left = Math.max(
          0,
          Math.max(
            marker.left + 2 - (box.width - 2 * this.inset.x - this.#gutter),
            Math.min(this.#left, marker.left),
          ),
        );
      } else if (reveal) {
        const caret =
          geometry.view.revealOffset == null
            ? geometry.caret
            : this.#requireShaped().caret(this.#toRendered(geometry.view.revealOffset));
        this.#left = Math.max(
          0,
          Math.max(
            caret.left +
              this.#caretWidth(geometry.view.revealOffset ?? geometry.view.state.selection.focus) +
              1 -
              (box.width - 2 * this.inset.x - this.#gutter),
            Math.min(this.#left, caret.left),
          ),
        );
        this.#top = Math.max(
          0,
          Math.max(
            caret.top + caret.height - (box.height - 2 * this.inset.y),
            Math.min(this.#top, caret.top),
          ),
        );
      }
      if (!executionReveal && !reveal) break;
      geometry = this.#layout(undefined, undefined, color);
      if (this.#requireShaped().revision === revision) break;
    }
    this.#reveal = false;
    this.#width = geometry.width;
    this.#height = geometry.height;
    const extent = {
      width: this.wrap
        ? 0
        : geometry.width +
          this.#gutter +
          2 * this.inset.x +
          this.#caretWidth(this.#source.length) -
          1,
      height: geometry.height + 2 * this.inset.y,
    };
    if (extent.width !== this.scrollExtent?.width || extent.height !== this.scrollExtent.height) {
      this.scrollExtent = extent;
      // Layout decides the bars from it: lay out and draw again.
      this.invalidate();
    }
    const caret = geometry.caret;
    // Edits, replacement, folding and resize can shrink either scroll extent.
    // Reveal only ensures the caret is visible; it cannot keep stale offsets
    // from hiding content when the whole document now fits in the viewport.
    this.#clampScroll();
    const x = box.left + this.inset.x + this.#gutter - this.#left,
      y = box.top + this.inset.y - this.#top;
    this.caret = {
      left: x + caret.left,
      top: y + caret.top,
      right: x + caret.left + 1,
      bottom: y + caret.top + caret.height,
      width: 1,
      height: caret.height,
    };
    const paint = new this.kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(box.left, box.top, box.right, box.bottom),
        this.kit.ClipOp.Intersect,
        false,
      );
      // An empty field shows its hint where its text would start, in the
      // form controls' placeholder colour.
      if (this.placeholder && !geometry.view.document && !this.composing) {
        paint.setColor(this.colorFor?.(FIELD_PLACEHOLDER) ?? color);
        this.text.draw(
          canvas,
          this.placeholder,
          this.style,
          x,
          y,
          Math.max(1, box.width - 2 * this.inset.x),
          paint,
        );
      }
      paint.setColor(this.colorFor?.({ token: "accent", opacity: 0.05 }) ?? selectionColor);
      for (const line of this.transparentBackground ? [] : geometry.view.activeLines) {
        const first = this.#requireShaped().row(this.#toRendered(line.from));
        const last = this.#requireShaped().row(this.#toRendered(line.to));
        canvas.drawRect(
          this.kit.LTRBRect(box.left, y + first.top, box.right, y + last.top + last.height),
          paint,
        );
      }
      if (this.isCodeEditor && this.#gutter) {
        const gutter = this.colorFor?.({
          mix: [{ token: "input" }, { token: "accent", opacity: 1 }],
          ratio: 1 - EDITOR.gutterAccentMix,
        });
        if (gutter) {
          paint.setColor(gutter);
          canvas.drawRect(
            this.kit.LTRBRect(box.left, box.top, box.left + this.#gutter, box.bottom),
            paint,
          );
        }
        const border = this.colorFor?.({
          token: "foreground",
          opacity: EDITOR.gutterBorderOpacity,
        });
        if (border) {
          paint.setColor(border);
          canvas.drawRect(
            this.kit.LTRBRect(
              box.left + this.#gutter - 1,
              box.top,
              box.left + this.#gutter,
              box.bottom,
            ),
            paint,
          );
        }
      }
      // Search only prepared viewport blocks. Wrapped offscreen heights are
      // estimates, not permission to shape the whole document for a gutter.
      const viewport = this.#requireShaped().viewportRange(
        this.#top - this.inset.y,
        this.#top + box.height,
      );
      const lowerBound = (offset: number) => {
        let low = 0,
          high = this.#lines.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (skiaAt(this.#lines, middle, "Editor source line").from < offset) low = middle + 1;
          else high = middle;
        }
        return low;
      };
      const firstLine = lowerBound(this.#toSource(viewport.from));
      let low = firstLine,
        high = lowerBound(this.#toSource(viewport.to));
      while (low < high) {
        const middle = (low + high) >>> 1;
        const position = this.#requireShaped().row(
          this.#toRendered(skiaAt(this.#lines, middle, "Editor source line").from),
        );
        if (position.top + y < box.top) low = middle + 1;
        else high = middle;
      }
      const visible = [];
      let previousTop = -Infinity;
      for (let index = Math.max(firstLine, low - 1); index < this.#lines.length; index++) {
        const line = skiaAt(this.#lines, index, "Editor source line");
        const rendered = this.#toRendered(line.from);
        if (rendered >= viewport.to && rendered !== this.#toRendered(this.#source.length)) break;
        const position = this.#requireShaped().row(rendered);
        // The next source line can project onto the folded line's visual row.
        // Keep its gutter row distinct, as the DOM editor does for a collapsed range.
        const top = Math.max(position.top, previousTop + position.height);
        previousTop = top;
        if (top + y >= box.bottom) break;
        if (top + y + position.height >= box.top)
          visible.push({ ...line, position: { ...position, top } });
      }
      if (this.lineNumbers) {
        const [red, green, blue, alpha] = skiaColor(color);
        paint.setColor(this.kit.Color4f(red, green, blue, alpha * EDITOR.lineNumberOpacity));
        for (const { number, position } of visible) {
          this.text.draw(
            canvas,
            String(number),
            { ...this.style, align: "right" },
            box.left + (geometry.view.diagnostics.length ? EDITOR.markerGutterWidth : 0),
            position.top + y,
            codeEditorLineNumberWidth(this.#lineCount) - EDITOR.lineNumberInsetRight,
            paint,
          );
        }
      }
      this.#foldTargets = [];
      this.#gutterTargets = [];
      this.#diagnosticTargets = [];
      for (const { number: line, from: offset, to: markerOffset, position } of visible) {
        const top = y + position.top;
        const markers = geometry.view.lineMarkers.filter(
          (marker) => marker.from >= offset && marker.from < markerOffset,
        );
        const execution = markers.some((marker) => marker.kind === "execution");
        const diagnostics = geometry.view.diagnostics.filter(
          (item) => item.from >= offset && item.from < markerOffset,
        );
        if (diagnostics.length) {
          const token = diagnostics.some((item) => item.severity === "error")
            ? "danger"
            : diagnostics.some((item) => item.severity === "warning")
              ? "warning"
              : "accent";
          paint.setColor(this.colorFor?.({ token, opacity: 1 }) ?? color);
          canvas.drawCircle(box.left + 8, top + position.height / 2, 3, paint);
          const diagnostic = skiaAt(diagnostics, 0, "Editor diagnostic");
          this.#diagnosticTargets.push({
            offset: diagnostic.from,
            box: {
              left: box.left,
              right: box.left + 16,
              top,
              bottom: top + position.height,
              width: 16,
              height: position.height,
            },
          });
        }
        if (execution || markers.some((marker) => marker.kind === "separator")) {
          paint.setColor(
            this.kit.Color4f(
              skiaColor(selectionColor)[0],
              skiaColor(selectionColor)[1],
              skiaColor(selectionColor)[2],
              execution ? 0.15 : 0.4,
            ),
          );
          canvas.drawRect(
            this.kit.LTRBRect(
              box.left + this.#gutter,
              top,
              box.right,
              top + (execution ? position.height : 1),
            ),
            paint,
          );
        }
        const right = box.left + this.#gutter - (this.folding ? EDITOR.foldGutterWidth : 0);
        const control = (
          kind: "breakpoint" | "action" | "test",
          left: number,
          glyph: string,
          tint: InputColor = color,
        ) => {
          paint.setColor(tint);
          if (glyph === "*") canvas.drawCircle(left + 8, top + position.height / 2, 3, paint);
          else if (glyph === "play") this.#drawPlay(canvas, paint, left, top, position.height);
          else if (glyph) this.text.draw(canvas, glyph, this.style, left + 2, top, 14, paint);
          const bounds = {
            left,
            top,
            right: left + 16,
            bottom: top + position.height,
            width: 16,
            height: position.height,
          };
          this.#gutterTargets.push({
            box: bounds,
            input: { type: "gutter", kind, offset, bounds },
          });
        };
        if (this.breakpoints)
          control(
            "breakpoint",
            right - (this.codeActions ? 16 : 0) - (this.testMarks !== null ? 16 : 0) - 16,
            execution ? ">" : markers.some((m) => m.kind === "breakpoint") ? "*" : "",
          );
        const testMark = this.testMarks?.find((mark) => mark.line === line);
        if (testMark)
          control(
            "test",
            right - (this.codeActions ? 16 : 0) - 16,
            "play",
            this.colorFor?.(TEST_MARK_COLORS[testMark.status]) ?? color,
          );
        if (markers.some((m) => m.kind === "action")) control("action", right - 16, "+");
      }
      if (this.folding) {
        paint.setColor(color);
        for (const fold of geometry.view.folds) {
          if (
            geometry.view.hiddenFolds.some(
              (outer) => fold.from > outer.from && fold.from < outer.to,
            )
          )
            continue;
          const rendered = this.#toRendered(fold.from);
          if (rendered < viewport.from || rendered >= viewport.to) continue;
          const position = this.#requireShaped().row(rendered);
          const top = y + position.top;
          if (top + position.height < box.top || top >= box.bottom) continue;
          const left = box.left + this.#gutter - EDITOR.foldGutterWidth;
          const iconLeft = left + 1;
          const iconTop = top + (position.height - 12) / 2;
          this.drawFoldIcon?.(canvas, fold.collapsed ? "chevron-right" : "chevron-down", {
            left: iconLeft,
            top: iconTop,
            right: iconLeft + 12,
            bottom: iconTop + 12,
            width: 12,
            height: 12,
          });
          this.#foldTargets.push({
            from: fold.from,
            box: {
              left,
              top,
              right: left + 14,
              bottom: top + position.height,
              width: 14,
              height: position.height,
            },
          });
        }
      }
      if (this.#gutter) {
        canvas.clipRect(
          this.kit.LTRBRect(box.left + this.#gutter, box.top, box.right, box.bottom),
          this.kit.ClipOp.Intersect,
          false,
        );
      }
      paint.setColor(
        this.isCodeEditor
          ? (this.colorFor?.(CODE_EDITOR_MARK_LOOK.bookmark) ?? selectionColor)
          : this.kit.Color4f(
              skiaColor(selectionColor)[0],
              skiaColor(selectionColor)[1],
              skiaColor(selectionColor)[2],
              0.14,
            ),
      );
      for (const mark of geometry.bookmarks)
        canvas.drawRect(
          this.kit.LTRBRect(x, y + mark.top, box.right, y + mark.top + mark.height),
          paint,
        );
      paint.setColor(
        this.isCodeEditor
          ? (this.colorFor?.(CODE_EDITOR_MARK_LOOK.search) ?? selectionColor)
          : selectionColor,
      );
      if (geometry.view.search.open)
        for (const match of geometry.view.search.matches)
          for (const r of geometry.range(match.from, match.to))
            canvas.drawRect(
              this.kit.LTRBRect(x + r.left, y + r.top, x + r.left + r.width, y + r.top + r.height),
              paint,
            );
      if (focused) {
        for (const bracket of geometry.view.brackets) {
          paint.setColor(
            this.colorFor?.({
              token: bracket.matched ? "accent" : "danger",
              opacity: 1,
            }) ?? color,
          );
          for (const r of geometry.range(bracket.offset, bracket.offset + 1))
            canvas.drawRect(
              this.kit.XYWHRect(x + r.left, y + r.top + r.height - 2, r.width, 2),
              paint,
            );
        }
      }
      paint.setColor(
        this.isCodeEditor
          ? (this.colorFor?.(CODE_EDITOR_MARK_LOOK.selection) ?? selectionColor)
          : selectionColor,
      );
      for (const r of geometry.ranges)
        canvas.drawRect(
          this.kit.LTRBRect(x + r.left, y + r.top, x + r.left + r.width, y + r.top + r.height),
          paint,
        );
      for (const peer of geometry.remote) {
        const c = this.colorFor?.(peer.color) ?? color;
        const [red, green, blue, alpha] = skiaColor(c);
        paint.setColor(this.kit.Color4f(red, green, blue, alpha * 0.2));
        for (const r of peer.ranges)
          canvas.drawRect(
            this.kit.LTRBRect(x + r.left, y + r.top, x + r.left + r.width, y + r.top + r.height),
            paint,
          );
      }
      this.#layout(undefined, canvas, color);
      paint.setColor(color);
      if (focused && this.#blink.visible) {
        const selections = geometry.view.state.composing
          ? [geometry.view.state.selection]
          : geometry.view.selections;
        for (const [index, c] of geometry.carets.entries()) {
          const shape = this.#caretShape(
            c,
            skiaAt(selections, index, "Editor caret selection").focus,
          );
          drawTextCaret(
            this.kit,
            canvas,
            paint,
            {
              ...shape,
              left: x + shape.left,
              right: x + shape.right,
              top: y + shape.top,
              bottom: y + shape.bottom,
            },
            this.caretStyle,
            color,
            this.caretBackground ?? this.kit.WHITE,
            () => {
              this.#requireShaped().draw(canvas, x, y, c.top, c.top + c.height);
            },
          );
        }
      }
      for (const peer of geometry.remote) {
        const c = peer.caret;
        paint.setColor(this.colorFor?.(peer.color) ?? color);
        canvas.drawRect(
          this.kit.LTRBRect(x + c.left, y + c.top, x + c.left + 2, y + c.top + c.height),
          paint,
        );
        this.text.draw(
          canvas,
          peer.name,
          { family: "ui", size: 11, lineHeight: 1.2 },
          x + c.left + 3,
          Math.max(box.top, y + c.top - 13),
          Math.max(1, box.right - x - c.left - 3),
          paint,
        );
      }
      paint.setColor(color);
      const composition = geometry.view.state.composing;
      if (composition) {
        const underlines = geometry.range(composition.start, composition.end);
        for (const r of underlines)
          canvas.drawRect(
            this.kit.LTRBRect(
              x + r.left,
              y + r.top + r.height - 1,
              x + r.left + r.width,
              y + r.top + r.height,
            ),
            paint,
          );
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
    const anchorAt = (offset: number) => {
      const caret = this.#requireShaped().caret(this.#toRendered(offset));
      const left = box.left + this.inset.x + this.#gutter - this.#left + caret.left;
      const top = box.top + this.inset.y - this.#top + caret.top;
      return { left, top, right: left + 1, bottom: top + caret.height };
    };
    const view = geometry.view;
    this.onChrome?.({
      session: view.session,
      search: {
        open: view.search.open,
        focusRevision: view.search.focusRevision,
        query: view.search.query,
        matchCount: view.search.matches.length,
        error: view.search.error,
        pending: view.search.pending,
      },
      goToLine: view.goToLine,
      completion: view.completion,
      signatureHelp: view.signatureHelp,
      dataTip: view.dataTip,
      focused,
      space: box,
      caret: anchorAt(view.state.selection.focus),
      signature: view.signatureHelp ? anchorAt(view.signatureHelp.offset) : null,
      tip: view.dataTip ? anchorAt(view.dataTip.offset) : null,
    });
  }
}
