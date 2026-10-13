import { EditorInputPending, EditorInputQueue } from "./editor-input-queue.ts";
import { EditingNavigationCancelled } from "./editing-contract.ts";
import type { EditingPointerRun } from "./editing-contract.ts";
import { editorPointerHit } from "./editor-pointer-hit.ts";
import { editorKey, type EditorKeyboardPlatform } from "./editor-key.ts";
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
import { EditorClicks } from "./editor-clicks.ts";
import type { EditingInput, EditingPresentation, EditingRequest } from "./editing-contract.ts";
import type { SkiaApi, SkiaCanvas, InputColor } from "./skia-api.ts";
import type { Rect, TypographyState, ThemeColor, TextRangeState, EventModifiers } from "./types.ts";
import type { SkiaText } from "./skia-text.ts";

const pendingEditorLayout = Symbol("Pending editor layout");

/** Projection only: the toolkit session supplied through execute owns text,
 * selection, composition and undo. This object owns viewport and shaping. */
export class SkiaEditorSurface {
  keyboardPlatform?: EditorKeyboardPlatform;
  readonly #inputQueue = new EditorInputQueue();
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
        results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
      ),
    ];
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, "Editor input and layout retirement failed");
  }

  #presentation: EditingPresentation | null = null;
  #shaped: SkiaEditorParagraphs | null = null;
  #accessibilityRows: readonly EditorVisualRow[] | null = null;
  #accessibilityLines: readonly (readonly [number, number])[] | null = null;
  #accessibilityProjection = 0;
  #signature: ReturnType<SkiaText["editingLayout"]> | null = null;
  #signatureKey = "";
  #tipShape: ReturnType<SkiaText["editingLayout"]> | null = null;
  #tipKey = "";
  #tipBox: Rect | null = null;
  #tipLink: Rect | null = null;
  #hoverTimer: ReturnType<typeof setTimeout> | null = null;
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
  #hintRanges: (TextRangeState & { hint: EditingPresentation["inlayHints"][number] })[] = [];
  #rangeSource: { syntax: readonly TextRangeState[]; projection: number } | null = null;
  #projectedRanges: TextRangeState[] = [];
  #rangeColors: ThemeColor[] = [];
  #rangeRevision = 0;
  #color: InputColor | undefined;
  #panelTargets: { box: Rect; run: (x: number, y: number) => void }[] = [];
  #completionTargets: { box: Rect; index: number }[] = [];
  #foldTargets: { box: Rect; from: number }[] = [];
  #gutterTargets: { box: Rect; input: EditingInput }[] = [];
  #diagnosticTargets: { box: Rect; offset: number }[] = [];
  #panelFields = new Map<
    "text" | "replacement" | "line",
    {
      key: string;
      value: string;
      shape: ReturnType<SkiaText["editingLayout"]>;
      box: Rect;
      left: number;
    }
  >();
  #panelDrag: "text" | "replacement" | "line" | null = null;
  #panelRows = new WeakMap<
    ReturnType<SkiaText["editingLayout"]>,
    readonly (readonly [number, number])[]
  >();
  #panelSession: NonNullable<EditingPresentation["goToLine"]>["session"] | undefined;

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
    if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
    this.#hoverTimer = null;
    this.#tipShape?.dispose();
    this.#tipShape = null;
    this.#shaped?.dispose();
    this.#shaped = null;
    this.#accessibilityRows = null;
    this.#accessibilityLines = null;
    this.#signature?.dispose();
    this.#signature = null;
    for (const field of this.#panelFields.values()) field.shape.dispose();
    this.#panelFields.clear();
  }
  #left = 0;
  #top = 0;
  #width = 0;
  #height = 0;
  #reveal = true;
  #executionRevealRevision = 0;
  #dragging = false;
  readonly #dragScroll = new EditorDragScroll(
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
  #stopDrag(): void {
    this.#dragging = false;
    this.#dragScroll.stop();
  }
  readonly #blink = new CaretBlink(() => this.invalidate());
  reducedMotion = false;

  box: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  caret: Rect | null = this.box;
  style: TypographyState = { family: "mono", size: 14, lineHeight: 1.4 };
  wrap = false;
  lineNumbers = false;
  folding = false;
  breakpoints = false;
  codeActions = false;
  password = false;
  readOnly = false;
  get #gutter(): number {
    return (
      (this.#presentation?.diagnostics.length ? 16 : 0) +
      (this.folding ? 14 : 0) +
      (this.breakpoints ? 16 : 0) +
      (this.codeActions ? 16 : 0) +
      (this.lineNumbers ? String(this.#lineCount).length * 9 + 12 : 0)
    );
  }
  colorFor: ((color: ThemeColor) => InputColor) | null = null;
  /** The text's inset inside the box the editor is drawn in: a code editor
   *  keeps its own margin; a text field's comes from its padding (layout). */
  insets: { readonly x: number; readonly y: number } = { x: 6, y: 4 };
  /** A one-line field centres its line in its box, as a browser does. */
  centerLine = false;
  /** The hint an empty field shows. */
  placeholder: string | null = null;
  #insetY = 4;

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
  ) {}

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
        (error) => {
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
    if (
      !["read", "copy", "hover", "data-tip-link"].includes(input.type) ||
      (input.type === "hover" && input.offset === null)
    ) {
      if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
      this.#hoverOffset = null;
      this.#blink.reset();
    }
    const next = this.execute({ session: this.#presentation?.session, input });
    if (next.revealRevision !== this.#presentation?.revealRevision && next.revealRevision)
      this.#reveal = true;
    if (this.#presentation && next.document !== this.#presentation.document) {
      if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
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
    return !!(
      this.#presentation?.state.composing ||
      this.#presentation?.search.field?.state.composing ||
      this.#presentation?.goToLine?.state.composing
    );
  }

  hover(point: { x: number; y: number } | null): void {
    const contains = (box: Rect | null) =>
      box &&
      point &&
      point.x >= box.left &&
      point.x <= box.right &&
      point.y >= box.top &&
      point.y <= box.bottom;
    if (contains(this.#tipBox)) return;
    let offset: number | null =
      this.#diagnosticTargets.find((item) => contains(item.box))?.offset ?? null;
    if (offset === null && point && point.x >= this.box.left + this.#gutter && contains(this.box)) {
      if (!this.#queryLayout()) return;
      const layout = this.#layout(point);
      const caret = this.#shaped!.caret(this.#toRendered(layout.hit));
      const x = point.x - this.box.left - this.insets.x - this.#gutter + this.#left;
      const y = point.y - this.box.top - this.#insetY + this.#top;
      if (Math.abs(x - caret.left) <= 12 && y >= caret.top && y <= caret.top + caret.height)
        offset = layout.hit;
    }
    if (offset === this.#hoverOffset) return;
    if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
    this.#hoverTimer = null;
    this.#hoverOffset = offset;
    if (offset === null) {
      if (this.#presentation?.hover || this.#presentation?.dataTip)
        this.apply({ type: "hover", offset: null });
    } else
      this.#hoverTimer = setTimeout(() => {
        this.#hoverTimer = null;
        this.apply({ type: "hover", offset });
      }, 200);
  }

  key(key: string, modifiers: EventModifiers): EditingPresentation {
    let result = this.#applyNow({ type: "read" });
    let prepared = false;
    let preparedRevision = -1;
    let cancelled = false;
    const pending = this.dispatchInput(() => {
      if (cancelled) return;
      const view = this.#applyNow({ type: "read" });
      const shortcut = editorKey(key, modifiers, this.keyboardPlatform);
      const m = shortcut.modifiers;
      if (
        (!prepared || preparedRevision !== view.state.revision) &&
        this.prepareNavigation &&
        !view.state.composing &&
        !view.search.field &&
        !view.goToLine &&
        (shortcut.key === "ArrowLeft" || shortcut.key === "ArrowRight") &&
        !m.meta &&
        !m.ctrl &&
        !m.alt
      ) {
        throw new EditorInputPending(
          this.prepareNavigation(view.session, shortcut.key === "ArrowRight", m.shift).then(
            () => {
              prepared = true;
              preparedRevision = view.state.revision;
            },
            (error) => {
              if (!(error instanceof EditingNavigationCancelled)) throw error;
              prepared = true;
              cancelled = true;
            },
          ),
        );
      }
      if (cancelled) return;
      result = this.#keyReady(key, modifiers);
    });
    return pending ? { ...result, handled: true } : result;
  }

  #keyReady(key: string, modifiers: EventModifiers): EditingPresentation {
    const platform = this.keyboardPlatform;
    const shortcut = editorKey(key, modifiers, platform);
    if (this.#presentation?.search.field || this.#presentation?.goToLine)
      return this.apply({ type: "key", key, modifiers, platform });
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
    )
      return this.apply({ type: "key", key, modifiers, platform });
    const { view } = this.#layout();
    const shaped = this.#shaped!;
    const hit = (x: number, y: number) => this.#toSource(shaped.hit(x, y)) ?? view.document.length;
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
    while (true) {
      while (navigation.values.length < view.selections.length) {
        const index = navigation.values.length;
        navigation.values.push(geometry(view.selections[index], index));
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
    return this.#offsets ? this.#offsets.at(offset)! : offset;
  }
  #toSource(offset: number): number {
    return this.#original ? this.#original.at(offset)! : offset;
  }

  #pendingGeometry(error: unknown): boolean {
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
        this.#top - this.#insetY,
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
        .prepareAsync(top - this.#insetY, top + this.box.height, offsets, shapeOffsets)
        .then((nextTop) => {
          if (
            !this.#stopped &&
            this.#shaped === shaped &&
            this.#shapeKey === shapeKey &&
            this.#top === top &&
            nextTop !== null
          )
            this.#top = nextTop + this.#insetY;
        });
      this.#pendingLayout = pending;
      void pending.then(
        () => {
          if (this.#pendingLayout === pending) this.#pendingLayout = null;
          if (!this.#stopped) this.invalidate();
        },
        (error) => {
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
  accessibilityLines(field: "document" | "text" | "replacement" | "line", value: string) {
    if (field !== "document") {
      const panel = this.#panelFields.get(field);
      if (!panel || panel.value !== value) return null;
      let rows = this.#panelRows.get(panel.shape);
      if (!rows) {
        rows = panel.shape
          .getLineMetrics()
          .map((row) => [row.startIndex, row.endIncludingNewline] as const);
        this.#panelRows.set(panel.shape, rows);
      }
      return rows;
    }
    if (!this.#queryLayout()) return null;
    const shaped = this.#shaped!;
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

  accessibilityFrame(
    field: "document" | "text" | "replacement" | "line",
    value: string,
    start: number,
    end: number,
  ): Rect | null {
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
    if (field === "document") {
      if (!this.#queryLayout()) return null;
      if (
        !this.#prepareGeometry(this.#shaped!, [], [this.#toRendered(start), this.#toRendered(end)])
      )
        return null;
      frame = this.#shaped!.rangeFrame(this.#toRendered(start), this.#toRendered(end));
      left = this.box.left + this.insets.x + this.#gutter - this.#left;
      top = this.box.top + this.#insetY - this.#top;
    } else {
      const panel = this.#panelFields.get(field);
      if (!panel || panel.value !== value) return null;
      const rects = start === end ? [panel.shape.caret(start)] : panel.shape.ranges(start, end);
      if (!rects.length) return null;
      const x = Math.min(...rects.map((r) => r.left)),
        y = Math.min(...rects.map((r) => r.top));
      frame = {
        left: x,
        top: y,
        width: Math.max(...rects.map((r) => r.left + r.width)) - x,
        height: Math.max(...rects.map((r) => r.top + r.height)) - y,
      };
      left = panel.box.left + 4 - panel.left;
      top = panel.box.top + 2;
    }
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
    field: "document" | "text" | "replacement" | "line",
    value: string,
    x: number,
    y: number,
  ): { start: number; end: number } | null {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (field !== "document") {
      const panel = this.#panelFields.get(field);
      if (
        !panel ||
        panel.value !== value ||
        x < panel.box.left ||
        x >= panel.box.right ||
        y < panel.box.top ||
        y >= panel.box.bottom
      )
        return null;
      return panel.shape.hitRange(x - panel.box.left - 4 + panel.left, y - panel.box.top - 2);
    }
    if (
      x < this.box.left + this.insets.x + this.#gutter ||
      x >= this.box.right ||
      y < this.box.top ||
      y >= this.box.bottom
    )
      return null;
    if (!this.#queryLayout()) return null;
    const range = this.#shaped!.hitRange(
      x - this.box.left - this.insets.x - this.#gutter + this.#left,
      y - this.box.top - this.#insetY + this.#top,
    );
    if (!range || this.#hintRanges.some((hint) => range.start < hint.end && range.end > hint.start))
      return null;
    const start = this.#toSource(range.start);
    // Several displayed spaces can represent a single source tab.
    const end = Math.min(value.length, Math.max(start + 1, this.#toSource(range.end)));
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
        !/[\r\t]/.test(source)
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
        const special = /[\r\t]/g;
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
                opacity: 0.6,
                background: { token: "foreground", opacity: 0.08 },
              },
            });
          }
          while (boundaries[boundary] <= i) boundary++;
          if (i < source.length && (this.password || (source[i] !== "\r" && source[i] !== "\t"))) {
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
          const c = source[i];
          let rendered = this.password ? "•" : c;
          if (!this.password && c === "\r" && source[i + 1] === "\n") rendered = "";
          else if (!this.password && c === "\r") rendered = "\n";
          else if (!this.password && c === "\t") rendered = " ".repeat(4 - (column % 4));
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
    const width = Math.max(1, this.box.width - 2 * this.insets.x - this.#gutter);
    if (
      this.#rangeSource?.syntax !== view.syntax ||
      this.#rangeSource.projection !== this.#projectionRevision
    ) {
      let hintIndex = 0;
      const ranges = view.syntax.flatMap((r) => {
        const end = this.#toRendered(r.end);
        let start = this.#toRendered(r.start);
        const pieces: TextRangeState[] = [];
        while (hintIndex < this.#hintRanges.length && this.#hintRanges[hintIndex].end <= start)
          hintIndex++;
        for (
          let i = hintIndex;
          i < this.#hintRanges.length && this.#hintRanges[i].start < end;
          i++
        ) {
          const hint = this.#hintRanges[i];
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
      this.style,
      this.wrap,
      width,
      this.#color,
      palette,
    ]);
    if (!this.#shaped || this.#shapeKey !== key) {
      const next = this.#shaped ?? new SkiaEditorParagraphs();
      next.deferMissing = this.#deferLayout;
      next.update(
        this.#rendered,
        ranges,
        JSON.stringify([this.style, this.wrap, width, this.#color, palette]),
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
        this.text.asyncEditingLayout && !this.style.vertical
          ? (value, ranges, signal) =>
              this.text.editingLayoutAsync(
                value,
                { ...this.style, nowrap: !this.wrap },
                width,
                this.#color,
                { state: { text: value + "\u200b", ranges, links: [] } },
                {
                  color: (value) => this.colorFor?.(value) ?? this.#color ?? this.kit.BLACK,
                  icon: () => {},
                },
                signal,
              )
          : null,
      );
      this.#shaped = next;
      this.#shapeKey = key;
    }
    const shaped = this.#shaped;
    shaped.deferMissing = this.#deferLayout;
    const projection = this.#offsets;
    const offsets = (offset: number) => (projection ? projection.at(offset)! : offset);
    // Resolve lazily: draw may reveal the caret and move the viewport after
    // measuring it. Input hit tests do not need any selection rectangles.
    const visible = () =>
      shaped.viewportRange(this.#top - this.#insetY, this.#top + this.box.height);
    const range = (a: number, b: number) => {
      const viewport = visible();
      return shaped.ranges(
        Math.max(viewport.from, offsets(Math.min(a, b))),
        Math.min(viewport.to, offsets(Math.max(a, b))),
      );
    };
    const selections = view.state.composing ? [view.state.selection] : view.selections;
    const requiredOffsets = (this.#requiredOffsets = [
      ...selections.map((selection) => offsets(selection.focus)),
      offsets(view.state.selection.focus),
      ...view.remoteSelections.map((selection) =>
        offsets(Math.min(source.length, selection.focus)),
      ),
      ...(view.revealOffset == null ? [] : [offsets(view.revealOffset)]),
      ...(view.executionReveal ? [offsets(view.executionReveal.offset)] : []),
      ...(view.signatureHelp ? [offsets(view.signatureHelp.offset)] : []),
      ...(view.dataTip ? [offsets(view.dataTip.offset)] : []),
    ]);
    if (this.#deferLayout && !this.#prepareGeometry(shaped, requiredOffsets))
      throw pendingEditorLayout;
    this.#top =
      shaped.prepare(this.#top - this.#insetY, this.#top + this.box.height, requiredOffsets) +
      this.#insetY;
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
          point.x - this.box.left - this.insets.x - this.#gutter + this.#left,
          point.y - this.box.top - this.#insetY + this.#top,
        )
      : offsets(view.state.selection.focus);
    if (canvas)
      shaped.draw(
        canvas,
        this.box.left + this.insets.x + this.#gutter - this.#left,
        this.box.top + this.#insetY - this.#top,
        this.#top,
        this.#top + this.box.height,
      );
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
      hit: this.#toSource(hit) ?? source.length,
      inlineHint: this.#hintRanges.find((range) => hit >= range.start && hit < range.end)?.hint,
      atomicHit:
        this.#hintRanges.some((range) => hit >= range.start && hit < range.end) ||
        view.hiddenFolds.some((fold) => this.#toSource(hit) === fold.from),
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
      const tip = this.#tipLink;
      if (tip && x >= tip.left && x <= tip.right && y >= tip.top && y <= tip.bottom) {
        this.apply({ type: "data-tip-link" });
        this.apply({ type: "hover", offset: null });
        return true;
      }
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
      const completion = this.#completionTargets.find(
        ({ box }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
      if (completion) {
        this.apply({
          type: "completion",
          action: "accept",
          index: completion.index,
        });
        return true;
      }
      const target = this.#panelTargets.find(
        ({ box }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
      if (target) {
        target.run(x, y);
        return true;
      }
    }
    if (this.#panelDrag) {
      const field = this.#panelDrag,
        geometry = this.#panelFields.get(field)!;
      const offset = geometry.shape.hit(
        x - geometry.box.left - 4 + geometry.left,
        y - geometry.box.top - 2,
      );
      this.#panelInput(
        field,
        {
          type: "pointer",
          phase: type,
          offset,
          extend: shift,
          add: false,
        },
        this.#panelSession,
      );
      if (type === "up" || type === "cancel") this.#panelDrag = null;
      return true;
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
      const view = this.#presentation!;
      const cached = this.#pointerRuns;
      if (
        !cached ||
        cached.document !== view.document ||
        (cached.offset !== hit && !cached.runs.some((run) => run.from < hit && hit < run.to))
      ) {
        const offset = hit;
        throw new EditorInputPending(
          this.preparePointer(view.session, offset).then(
            (runs) => {
              this.#pointerRuns = { document: view.document, offset, runs };
            },
            (error) => {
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
        x - this.box.left - this.insets.x - this.#gutter + this.#left,
        y - this.box.top - this.#insetY + this.#top,
        (at, association) => {
          const caret = this.#shaped!.caret(this.#toRendered(at), association);
          return { ...caret, bottom: caret.top + caret.height };
        },
        (at) => {
          if (at === view.document.length) return [at];
          const segment = this.#pointerSegments!.segments.containing(at);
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
        const caret = this.#shaped!.caret(this.#toRendered(hit));
        const distance = x - this.box.left - this.insets.x - this.#gutter + this.#left - caret.left;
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
    this.#left += x;
    this.#top += y;
    this.#clampScroll();
    this.#reveal = false;
    this.invalidate();
  }

  #clampScroll(): void {
    this.#left = Math.max(
      0,
      Math.min(Math.max(0, this.#width - this.box.width + this.#gutter + 14), this.#left),
    );
    this.#top = Math.max(0, Math.min(Math.max(0, this.#height - this.box.height + 8), this.#top));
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
      // Geometry is unavailable until this exact document has been shaped.
      this.caret = null;
      this.#panelTargets = [];
      this.#completionTargets = [];
      this.#foldTargets = [];
      this.#gutterTargets = [];
      this.#diagnosticTargets = [];
      this.#tipBox = null;
      this.#tipLink = null;
      const paint = new this.kit.Paint();
      try {
        paint.setColor(color);
        this.text.draw(
          canvas,
          "Preparing text…",
          { family: "ui", size: 12 },
          box.left + 6,
          box.top + 4,
          Math.max(1, box.width - 12),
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

  #drawReady(
    canvas: SkiaCanvas,
    box: Rect,
    color: InputColor,
    selectionColor: InputColor,
    focused: boolean,
  ): void {
    this.#blink.enable(focused && !this.composing && !this.reducedMotion);
    const outer = box;
    const presentation = this.apply({ type: "read" });
    const search = presentation.search;
    if (search.open || presentation.goToLine) {
      const height = Math.max(1, box.height - (presentation.goToLine ? 62 : 90));
      box = { ...box, height, bottom: box.top + height };
    }
    this.box = box;
    if (box.width <= 0 || box.height <= 0) return;
    this.#insetY = this.insets.y;
    let geometry = this.#layout(undefined, undefined, color);
    // A one-line field's line sits in the middle of its box.
    if (this.centerLine) this.#insetY = Math.max(0, (box.height - geometry.caret.height) / 2);
    const execution = geometry.view.executionReveal;
    const executionReveal = execution && execution.revision !== this.#executionRevealRevision;
    const reveal = this.#reveal;
    while (true) {
      const revision = this.#shaped!.revision;
      if (executionReveal) {
        this.#executionRevealRevision = execution.revision;
        const marker = this.#shaped!.caret(this.#toRendered(execution.offset));
        this.#top = Math.max(
          0,
          marker.top + marker.height / 2 - (box.height - 2 * this.#insetY) / 2,
        );
        this.#left = Math.max(
          0,
          Math.max(
            marker.left + 2 - (box.width - 2 * this.insets.x - this.#gutter),
            Math.min(this.#left, marker.left),
          ),
        );
      } else if (reveal) {
        const caret =
          geometry.view.revealOffset == null
            ? geometry.caret
            : this.#shaped!.caret(this.#toRendered(geometry.view.revealOffset));
        this.#left = Math.max(
          0,
          Math.max(
            caret.left + 2 - (box.width - 2 * this.insets.x - this.#gutter),
            Math.min(this.#left, caret.left),
          ),
        );
        this.#top = Math.max(
          0,
          Math.max(
            caret.top + caret.height - (box.height - 2 * this.#insetY),
            Math.min(this.#top, caret.top),
          ),
        );
      }
      if (!executionReveal && !reveal) break;
      geometry = this.#layout(undefined, undefined, color);
      if (this.#shaped!.revision === revision) break;
    }
    this.#reveal = false;
    this.#width = geometry.width;
    this.#height = geometry.height;
    const caret = geometry.caret;
    // Edits, replacement, folding and resize can shrink either scroll extent.
    // Reveal only ensures the caret is visible; it cannot keep stale offsets
    // from hiding content when the whole document now fits in the viewport.
    this.#clampScroll();
    const x = box.left + this.insets.x + this.#gutter - this.#left,
      y = box.top + this.#insetY - this.#top;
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
      if (this.placeholder && !presentation.document && !this.composing) {
        paint.setColor(this.colorFor?.({ token: "foreground", opacity: 0.4 }) ?? color);
        this.text.draw(
          canvas,
          this.placeholder,
          this.style,
          x,
          y,
          Math.max(1, box.width - 2 * this.insets.x),
          paint,
        );
      }
      paint.setColor(this.colorFor?.({ token: "accent", opacity: 0.05 }) ?? selectionColor);
      for (const line of geometry.view.activeLines) {
        const first = this.#shaped!.row(this.#toRendered(line.from));
        const last = this.#shaped!.row(this.#toRendered(line.to));
        canvas.drawRect(
          this.kit.LTRBRect(box.left, y + first.top, box.right, y + last.top + last.height),
          paint,
        );
      }
      // Search only prepared viewport blocks. Wrapped offscreen heights are
      // estimates, not permission to shape the whole document for a gutter.
      const viewport = this.#shaped!.viewportRange(
        this.#top - this.#insetY,
        this.#top + box.height,
      );
      const lowerBound = (offset: number) => {
        let low = 0,
          high = this.#lines.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (this.#lines[middle].from < offset) low = middle + 1;
          else high = middle;
        }
        return low;
      };
      const firstLine = lowerBound(this.#toSource(viewport.from));
      let low = firstLine,
        high = lowerBound(this.#toSource(viewport.to));
      while (low < high) {
        const middle = (low + high) >>> 1;
        const position = this.#shaped!.row(this.#toRendered(this.#lines[middle].from));
        if (position.top + y < box.top) low = middle + 1;
        else high = middle;
      }
      const visible = [];
      for (let index = Math.max(firstLine, low - 1); index < this.#lines.length; index++) {
        const line = this.#lines[index];
        const rendered = this.#toRendered(line.from);
        if (rendered >= viewport.to && rendered !== this.#toRendered(this.#source.length)) break;
        const position = this.#shaped!.row(rendered);
        if (position.top + y >= box.bottom) break;
        if (position.top + y + position.height >= box.top) visible.push({ ...line, position });
      }
      if (this.lineNumbers) {
        paint.setColor(color);
        for (const { number, position } of visible) {
          this.text.draw(
            canvas,
            String(number),
            this.style,
            box.left + 4 + (geometry.view.diagnostics.length ? 16 : 0),
            position.top + y,
            this.#gutter -
              (geometry.view.diagnostics.length ? 16 : 0) -
              6 -
              (this.folding ? 14 : 0) -
              (this.breakpoints ? 16 : 0) -
              (this.codeActions ? 16 : 0),
            paint,
          );
        }
      }
      this.#foldTargets = [];
      this.#gutterTargets = [];
      this.#diagnosticTargets = [];
      for (const { from: offset, to: markerOffset, position } of visible) {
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
          this.#diagnosticTargets.push({
            offset: diagnostics[0].from,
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
              selectionColor[0],
              selectionColor[1],
              selectionColor[2],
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
        const right = box.left + this.#gutter - (this.folding ? 14 : 0);
        const control = (kind: "breakpoint" | "action", left: number, glyph: string) => {
          paint.setColor(color);
          if (glyph === "*") canvas.drawCircle(left + 8, top + position.height / 2, 3, paint);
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
            right - (this.codeActions ? 16 : 0) - 16,
            execution ? ">" : markers.some((m) => m.kind === "breakpoint") ? "*" : "",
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
          const position = this.#shaped!.row(rendered);
          const top = y + position.top;
          if (top + position.height < box.top || top >= box.bottom) continue;
          const left = box.left + this.#gutter - 14;
          this.text.draw(canvas, fold.collapsed ? ">" : "v", this.style, left, top, 14, paint);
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
        this.kit.Color4f(selectionColor[0], selectionColor[1], selectionColor[2], 0.14),
      );
      for (const mark of geometry.bookmarks)
        canvas.drawRect(
          this.kit.LTRBRect(x, y + mark.top, box.right, y + mark.top + mark.height),
          paint,
        );
      paint.setColor(selectionColor);
      if (search.open)
        for (const match of search.matches)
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
      paint.setColor(selectionColor);
      for (const r of geometry.ranges)
        canvas.drawRect(
          this.kit.LTRBRect(x + r.left, y + r.top, x + r.left + r.width, y + r.top + r.height),
          paint,
        );
      for (const peer of geometry.remote) {
        const c = this.colorFor?.(peer.color) ?? color;
        paint.setColor(this.kit.Color4f(c[0], c[1], c[2], c[3] * 0.2));
        for (const r of peer.ranges)
          canvas.drawRect(
            this.kit.LTRBRect(x + r.left, y + r.top, x + r.left + r.width, y + r.top + r.height),
            paint,
          );
      }
      this.#layout(undefined, canvas, color);
      paint.setColor(color);
      if (focused && !search.field && !presentation.goToLine && this.#blink.visible)
        for (const c of geometry.carets)
          canvas.drawRect(
            this.kit.LTRBRect(x + c.left, y + c.top, x + c.left + 1, y + c.top + c.height),
            paint,
          );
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
      const signature = geometry.view.signatureHelp;
      if (signature && focused) {
        const width = Math.max(1, Math.min(420, box.width - 16));
        const style: TypographyState = {
          family: "mono",
          size: 13,
          lineHeight: 1.4,
        };
        const accent = this.colorFor?.({ token: "accent", opacity: 1 }) ?? color;
        const key = JSON.stringify([signature.text, signature.ranges, width, color, accent]);
        if (!this.#signature || key !== this.#signatureKey) {
          const next = this.text.editingLayout(
            signature.text,
            style,
            width,
            color,
            {
              state: {
                text: signature.text,
                ranges: signature.ranges,
                links: [],
              },
            },
            {
              color: (value) => this.colorFor?.(value) ?? color,
              icon: () => {},
            },
          );
          this.#signature?.dispose();
          this.#signature = next;
          this.#signatureKey = key;
        }
        const shaped = this.#signature;
        const anchor = this.#shaped!.caret(
          this.#toRendered(Math.min(this.#source.length, signature.offset)),
        );
        const popupWidth = Math.min(box.width, shaped.width + 12);
        const popupHeight = Math.min(box.height, shaped.height + 12);
        const left = Math.max(box.left, Math.min(box.right - popupWidth, x + anchor.left));
        const above = y + anchor.top - popupHeight;
        const top = Math.max(
          box.top,
          Math.min(
            box.bottom - popupHeight,
            above >= box.top ? above : y + anchor.top + anchor.height,
          ),
        );
        paint.setColor(this.colorFor?.({ token: "window", opacity: 1 }) ?? this.kit.WHITE);
        canvas.drawRect(this.kit.LTRBRect(left, top, left + popupWidth, top + popupHeight), paint);
        paint.setColor(accent);
        canvas.drawRect(this.kit.LTRBRect(left, top, left + popupWidth, top + 1), paint);
        canvas.save();
        try {
          canvas.clipRect(
            this.kit.LTRBRect(left + 6, top + 6, left + popupWidth - 6, top + popupHeight - 6),
            this.kit.ClipOp.Intersect,
            false,
          );
          shaped.draw(canvas, left + 6, top + 6);
        } finally {
          canvas.restore();
        }
      } else if (this.#signature) {
        this.#signature.dispose();
        this.#signature = null;
        this.#signatureKey = "";
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
    this.#drawPanels(canvas, outer, search, color, selectionColor, focused, presentation.goToLine);
    this.#drawTip(canvas, outer, geometry.view, color);
    this.#drawCompletion(canvas, outer, geometry.view, color, selectionColor, focused);
  }

  #drawTip(canvas: SkiaCanvas, box: Rect, view: EditingPresentation, color: InputColor): void {
    this.#tipBox = this.#tipLink = null;
    const tip = view.dataTip;
    if (!tip) {
      this.#tipShape?.dispose();
      this.#tipShape = null;
      this.#tipKey = "";
      return;
    }
    let width = Math.max(1, Math.min(420, box.width - 12));
    const value = tip.text + (tip.detail ? `\n\n${tip.detail}` : "");
    const style: TypographyState = {
      family: "ui",
      size: 12,
      lineHeight: 1.3,
      wordBreak: "break-word",
    };
    const key = JSON.stringify([value, width, color]);
    if (!this.#tipShape || key !== this.#tipKey) {
      const shape = this.text.editingLayout(value, style, width, color);
      this.#tipShape?.dispose();
      this.#tipShape = shape;
      this.#tipKey = key;
    }
    const shape = this.#tipShape;
    width = Math.min(
      width,
      Math.max(
        shape.width,
        tip.link ? this.text.measure(tip.link, { ...style, nowrap: true }).width : 0,
      ),
    );
    const height = Math.min(box.height, shape.height + 12 + (tip.link ? 24 : 0));
    const anchor = this.#shaped!.caret(this.#toRendered(tip.offset));
    const left = Math.max(
      box.left,
      Math.min(
        box.right - width - 12,
        box.left + this.insets.x + this.#gutter - this.#left + anchor.left,
      ),
    );
    const below = box.top + this.#insetY - this.#top + anchor.top + anchor.height;
    const top = Math.max(
      box.top,
      below + height <= box.bottom ? below : below - anchor.height - height,
    );
    this.#tipBox = {
      left,
      top,
      right: left + width + 12,
      bottom: top + height,
      width: width + 12,
      height,
    };
    const paint = new this.kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(left, top, Math.min(box.right, left + width + 12), top + height),
        this.kit.ClipOp.Intersect,
        false,
      );
      paint.setColor(this.colorFor?.({ token: "window", opacity: 1 }) ?? this.kit.WHITE);
      canvas.drawRect(this.kit.LTRBRect(left, top, left + width + 12, top + height), paint);
      paint.setColor(this.colorFor?.({ token: "accent", opacity: 1 }) ?? color);
      for (const [l, t, r, b] of [
        [left, top, left + width + 12, top + 1],
        [left, top + height - 1, left + width + 12, top + height],
        [left, top, left + 1, top + height],
        [left + width + 11, top, left + width + 12, top + height],
      ])
        canvas.drawRect(this.kit.LTRBRect(l, t, r, b), paint);
      shape.draw(canvas, left + 6, top + 6);
      if (tip.link) {
        const linkTop = top + height - 24;
        paint.setColor(this.colorFor?.({ token: "accent", opacity: 1 }) ?? color);
        this.text.draw(
          canvas,
          tip.link,
          { ...style, nowrap: true, underline: true },
          left + 6,
          linkTop + 3,
          width,
          paint,
        );
        this.#tipLink = {
          left,
          top: linkTop,
          right: left + width + 12,
          bottom: top + height,
          width: width + 12,
          height: 24,
        };
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  #drawCompletion(
    canvas: SkiaCanvas,
    outer: Rect,
    view: EditingPresentation,
    color: InputColor,
    selected: InputColor,
    focused: boolean,
  ): void {
    this.#completionTargets = [];
    const completion = view.completion;
    if (!completion || !focused || !this.caret) return;
    const rowHeight = 23;
    const count = Math.min(
      8,
      completion.options.length,
      Math.max(1, Math.floor((outer.height - 8) / rowHeight)),
    );
    const start = Math.max(
      0,
      Math.min(completion.options.length - count, completion.selected - count + 1),
    );
    const width = Math.max(1, Math.min(380, outer.width - 8));
    const info = completion.options[completion.selected].info;
    const style: TypographyState = {
      family: "ui",
      size: 12,
      lineHeight: 1.3,
      wordBreak: "break-word",
    };
    const infoHeight = info
      ? Math.min(
          64,
          Math.max(0, outer.height - count * rowHeight - 8),
          this.text.measure(info, style, Math.max(1, width - 12)).height + 8,
        )
      : 0;
    const height = count * rowHeight + infoHeight + 4;
    const left = Math.max(outer.left, Math.min(outer.right - width, this.caret.left));
    const top = Math.max(
      outer.top,
      this.caret.bottom + height <= outer.bottom ? this.caret.bottom : this.caret.top - height,
    );
    const paint = new this.kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(left, top, left + width, Math.min(outer.bottom, top + height)),
        this.kit.ClipOp.Intersect,
        false,
      );
      paint.setColor(this.colorFor?.({ token: "window", opacity: 1 }) ?? this.kit.WHITE);
      canvas.drawRect(this.kit.LTRBRect(left, top, left + width, top + height), paint);
      for (let row = 0; row < count; row++) {
        const index = start + row;
        const y = top + 2 + row * rowHeight;
        const box = {
          left,
          top: y,
          right: left + width,
          bottom: y + rowHeight,
          width,
          height: rowHeight,
        };
        if (index === completion.selected) {
          paint.setColor(selected);
          canvas.drawRect(this.kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
        }
        paint.setColor(color);
        const option = completion.options[index];
        this.text.draw(
          canvas,
          option.name + (option.detail ? `  ${option.detail}` : ""),
          { ...style, nowrap: true },
          left + 6,
          y + 3,
          Math.max(1, width - 12),
          paint,
        );
        this.#completionTargets.push({ box, index });
      }
      if (info && infoHeight) {
        paint.setColor(color);
        this.text.draw(
          canvas,
          info,
          style,
          left + 6,
          top + count * rowHeight + 6,
          Math.max(1, width - 12),
          paint,
        );
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  #panelInput(
    field: "line" | "text" | "replacement",
    input: EditingInput,
    session?: NonNullable<EditingPresentation["goToLine"]>["session"],
  ): void {
    this.apply(
      field === "line"
        ? { type: "line-field", session, input }
        : { type: "search-field", field, input },
    );
  }

  #drawPanels(
    canvas: SkiaCanvas,
    outer: Rect,
    search: EditingPresentation["search"],
    color: InputColor,
    selected: InputColor,
    focused: boolean,
    navigation: EditingPresentation["goToLine"],
  ): void {
    this.#panelTargets = [];
    if (!search.open && !navigation) {
      for (const field of this.#panelFields.values()) field.shape.dispose();
      this.#panelFields.clear();
      this.#panelDrag = null;
      return;
    }
    const paint = new this.kit.Paint();
    const background = this.colorFor?.({ token: "window", opacity: 1 }) ?? this.kit.WHITE;
    const top = Math.max(outer.top, outer.bottom - (navigation ? 62 : 90));
    const rect = (left: number, top: number, width: number, height: number): Rect => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const fill = (box: Rect, value: InputColor) => {
      paint.setColor(value);
      canvas.drawRect(this.kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
    };
    const label = (value: string, box: Rect) => {
      paint.setColor(color);
      this.text.draw(
        canvas,
        value,
        { family: "ui", size: 12, lineHeight: 1.3 },
        box.left + 4,
        box.top + 3,
        Math.max(1, box.width - 8),
        paint,
      );
    };
    const fieldWidth = Math.max(24, outer.width - 186);
    const buttonWidth = Math.max(16, Math.min(54, (outer.width - fieldWidth - 20) / 3));
    const buttonStart = outer.left + fieldWidth + 10;
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(outer.left, top, outer.right, outer.bottom),
        this.kit.ClipOp.Intersect,
        false,
      );
      fill(rect(outer.left, top, outer.width, outer.bottom - top), background);
      fill(rect(outer.left, top, outer.width, 1), color);
      if (navigation) label("Go to line", rect(outer.left, top + 2, outer.width, 22));
      const names = navigation ? (["line"] as const) : (["text", "replacement"] as const);
      for (const [index, name] of names.entries()) {
        const box = rect(outer.left + 4, top + (navigation ? 28 : 5) + index * 28, fieldWidth, 23);
        const active =
          name === "line"
            ? navigation!.state
            : search.field?.name === name
              ? search.field.state
              : null;
        const value = active?.text ?? (name === "line" ? navigation!.document : search.query[name]);
        const key = JSON.stringify([value, color]);
        let field = this.#panelFields.get(name);
        if (!field || field.key !== key) {
          const shape = this.text.editingLayout(
            value,
            { family: "mono", size: 13, lineHeight: 1.4, nowrap: true },
            Math.max(1, box.width - 8),
            color,
          );
          field?.shape.dispose();
          field = { key, value, shape, box, left: 0 };
          this.#panelFields.set(name, field);
        }
        field.box = box;
        const caret = active ? field.shape.caret(active.selection.focus) : null;
        if (caret)
          field.left = Math.max(
            0,
            Math.max(caret.left + 2 - box.width + 8, Math.min(field.left, caret.left)),
          );
        fill(box, color);
        fill(rect(box.left + 1, box.top + 1, box.width - 2, box.height - 2), background);
        canvas.save();
        try {
          canvas.clipRect(
            this.kit.LTRBRect(box.left + 2, box.top + 1, box.right - 2, box.bottom - 1),
            this.kit.ClipOp.Intersect,
            false,
          );
          if (active)
            for (const range of field.shape.ranges(
              Math.min(active.selection.anchor, active.selection.focus),
              Math.max(active.selection.anchor, active.selection.focus),
            ))
              fill(
                rect(
                  box.left + 4 + range.left - field.left,
                  box.top + 2 + range.top,
                  range.width,
                  range.height,
                ),
                selected,
              );
          if (value) field.shape.draw(canvas, box.left + 4 - field.left, box.top + 2);
          else if (!active) label(name === "text" ? "Find" : "Replace with", box);
          if (active?.composing)
            for (const range of field.shape.ranges(active.composing.start, active.composing.end))
              fill(
                rect(
                  box.left + 4 + range.left - field.left,
                  box.top + 2 + range.top + range.height - 1,
                  range.width,
                  1,
                ),
                color,
              );
          if (caret && focused) {
            this.caret = rect(
              box.left + 4 + caret.left - field.left,
              box.top + 2 + caret.top,
              1,
              caret.height,
            );
            fill(this.caret, color);
          }
        } finally {
          canvas.restore();
        }
        const geometry = field;
        this.#panelTargets.push({
          box,
          run: (x, y) => {
            this.#panelDrag = name;
            this.#panelSession = navigation?.session;
            this.#panelInput(
              name,
              {
                type: "pointer",
                phase: "down",
                offset: geometry.shape.hit(x - box.left - 4 + geometry.left, y - box.top - 2),
                extend: false,
                add: false,
              },
              navigation?.session,
            );
          },
        });
      }
      for (const [index, [title, action]] of (navigation
        ? ([
            ["Go", "submit"],
            ["Close", "close"],
          ] as const)
        : ([
            ["Prev", "previous"],
            ["Next", "next"],
            ["Close", "close"],
            ["Replace", "replace"],
            ["All", "replace-all"],
          ] as const)
      ).entries()) {
        const row = index < 3 ? 0 : 1,
          column = index < 3 ? index : index - 3;
        const box = rect(
          buttonStart + column * (buttonWidth + 3),
          top + (navigation ? 28 : 5) + row * 28,
          buttonWidth,
          23,
        );
        fill(box, color);
        fill(rect(box.left + 1, box.top + 1, box.width - 2, box.height - 2), background);
        label(title, box);
        if (!this.readOnly || (action !== "replace" && action !== "replace-all"))
          this.#panelTargets.push({
            box,
            run: () => {
              if (navigation)
                this.apply({
                  type: "go-to-line",
                  session: navigation.session,
                  action: action === "submit" ? "submit" : "close",
                });
              else if (action !== "submit") this.apply({ type: "search", input: { action } });
            },
          });
      }
      if (navigation) return;
      let left = outer.left + 4;
      for (const [key, title] of [
        ["caseSensitive", "Case"],
        ["wholeWord", "Word"],
        ["regexp", "Regex"],
      ] as const) {
        const box = rect(left, top + 62, 76, 22);
        left += 76;
        label(`${search.query[key] ? "[x]" : "[ ]"} ${title}`, box);
        this.#panelTargets.push({
          box,
          run: () => {
            this.apply({
              type: "search",
              input: { action: "update", query: { [key]: !search.query[key] } },
            });
          },
        });
      }
      label(
        search.pending ? "Searching…" : (search.error ?? `${search.matches.length} matches`),
        rect(left, top + 62, Math.max(1, outer.right - left), 22),
      );
    } finally {
      canvas.restore();
      paint.delete();
    }
  }
}
