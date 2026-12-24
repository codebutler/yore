import { promiseFrom } from "../../std/promise.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { textCaretRect, type TextCaretStyle } from "./text-caret.ts";
import { drawTextCaret } from "./skia-text-caret.ts";
import type { InputColor, SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type { PrepareRichEditingHost, RichEditingHost } from "./rich-editing-host.ts";
import type {
  RichTextTreePoint,
  RichTextTreePresentation,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";
import type { SkiaRichDocument } from "./skia-rich-document.ts";
import { SkiaRichPresentation, type SkiaRichView } from "./skia-rich-presentation.ts";
import type { Rect } from "./types.ts";
import {
  awaitRichEditingGeometry as awaitEditingGeometry,
  EditingGeometryPending,
  EditingUnavailable,
} from "./skia-editing-proxy.ts";

interface NavigationPlacement {
  readonly revision: number;
  readonly geometry: number;
  readonly affinity: -1 | 1;
  readonly vertical: boolean;
}

/** Native viewport over the toolkit's rich editing owner. Document layout is
 * supplied by the profile compiler; this surface owns only shapes, scrolling
 * and input geometry. Mount retirement still belongs to the toolkit. */
export class SkiaRichSurface {
  caretStyle: TextCaretStyle = "block";
  readonly owner: RichEditingHost;
  readonly #presentation: SkiaRichPresentation;
  readonly #widths = new WeakMap<object, number>();
  readonly #retired = new Error("Native rich surface is retired");
  #viewport: Rect;
  #scroll = { x: 0, y: 0 };
  #geometry = 0;
  #opened = false;
  #disposed = false;
  #affinity: -1 | 1 = 1;
  #navigation: NavigationPlacement | null = null;
  #provisional: { revision: number; selection: RichTextTreeSelection } | null = null;
  /** Where a text drag would drop, drawn as a caret beside the selection. */
  #drop: { revision: number; point: RichTextTreePoint } | null = null;
  #stickyX: number | null = null;
  readonly #lifetime = new AbortController();
  readonly #geometryWaits = new Set<Promise<void>>();
  readonly #expiredGeometry = new WeakSet<Promise<void>>();
  #staleSince: number | null = null;
  #painted: ReturnType<SkiaRichPresentation["lease"]> = null;

  /** Paint keeps its last content while exact geometry fills the worker cache. */
  paintGeometry<T>(read: () => T, fallback: T): T {
    try {
      return read();
    } catch (error) {
      if (error instanceof EditingUnavailable) return fallback;
      if (!(error instanceof EditingGeometryPending)) throw error;
      if (!this.#geometryWaits.has(error.ready) && !this.#expiredGeometry.has(error.ready)) {
        this.#geometryWaits.add(error.ready);
        let settled = false;
        void error.ready.then(
          () => {
            settled = true;
          },
          () => {},
        );
        void awaitEditingGeometry(
          () => {
            if (!settled) throw error;
          },
          this.#lifetime.signal,
          1,
        )
          .then(() => {
            if (!this.#disposed) this.invalidate();
          })
          .catch(() => this.#expiredGeometry.add(error.ready))
          .finally(() => this.#geometryWaits.delete(error.ready));
      }
      return fallback;
    }
  }

  constructor(
    private readonly kit: SkiaApi,
    viewport: Rect,
    attach: (prepare: PrepareRichEditingHost) => RichEditingHost,
    prepareLayout: (
      value: RichTextTreePresentation,
      width: number,
      signal: AbortSignal,
    ) => Promise<SkiaRichDocument>,
    private readonly invalidate: () => void,
    /** Runs after each presentation is installed, inside the owner's commit,
     * with the layout now on screen. */
    private readonly presented: (layout: object) => void = () => {},
  ) {
    this.#viewport = this.#validated(viewport);
    this.#presentation = new SkiaRichPresentation(async (value, signal) => {
      const width = this.#viewport.width;
      const layout = await prepareLayout(value, width, signal);
      this.#widths.set(layout, width);
      return layout;
    });
    this.owner = attach(async (value, signal) => {
      const install = await this.#presentation.prepare(value, signal);
      return () => {
        this.#check();
        const reveals = !value.fromOthers || this.#caretInView();
        install();
        const navigation = this.#navigation;
        const navigated =
          navigation?.revision === value.revision && navigation.geometry === this.#geometry;
        this.#affinity = navigated ? navigation.affinity : 1;
        // Only a run of vertical moves keeps its starting x; any other
        // presentation (typing, a click, a horizontal move) ends the run.
        if (!navigated || !navigation.vertical) this.#stickyX = null;
        this.#navigation = null;
        this.#geometry++;
        if (reveals) this.#revealCaret();
        else this.#clampScroll();
        this.invalidate();
        const currentView = this.#presentation.view;
        if (!currentView) throw new Error("Rich surface has no committed presentation");
        this.presented(currentView.layout);
      };
    });
  }

  #check(): void {
    if (this.#disposed) throw this.#retired;
  }

  #validated(rect: Rect): Rect {
    if (
      Object.values(rect).some((value) => !Number.isFinite(value)) ||
      rect.width < 0 ||
      rect.height < 0 ||
      rect.right !== rect.left + rect.width ||
      rect.bottom !== rect.top + rect.height
    )
      throw new RangeError("Invalid native rich viewport");
    return Object.freeze({ ...rect });
  }

  open(source: string) {
    this.#check();
    if (this.#opened) throw new Error("Native rich surface already opened");
    this.#opened = true;
    return this.owner.open(source);
  }

  async setViewport(rect: Rect): Promise<void> {
    this.#check();
    const next = this.#validated(rect);
    const resized = next.width !== this.#viewport.width;
    if (resized) this.#affinity = 1;
    this.#viewport = next;
    this.#geometry++;
    if (this.#opened) await (resized ? this.owner.refreshPresentation() : this.owner.flush());
    this.#check();
    this.#revealCaret();
    this.invalidate();
  }

  /** Whether the viewport changed width and its layout is still being made:
   * until it lands there is no geometry to answer from. */
  get resizePending(): boolean {
    const view = this.#presentation.view;
    return !!view && this.#widths.get(view.layout) !== this.#viewport.width;
  }

  #current() {
    this.#check();
    const view = this.#presentation.view;
    if (!view) throw new Error("Native rich surface has no presentation");
    if (this.#widths.get(view.layout) !== this.#viewport.width)
      throw new Error("Native rich surface resize is pending");
    return view;
  }

  /** Whether any of the caret is on screen, or its place is not known yet. */
  #caretInView(): boolean {
    const view = this.#presentation.view;
    if (!view) return true;
    const caret = this.paintGeometry(
      () => view.layout.treeCaret(view.selection.focus, this.#affinity),
      null,
    );
    if (!caret) return true;
    const { x, y } = this.#scroll;
    return (
      caret.right >= x &&
      caret.left <= x + this.#viewport.width &&
      caret.bottom > y &&
      caret.top < y + this.#viewport.height
    );
  }

  #revealCaret(): void {
    const view = this.#presentation.view;
    if (!view) return;
    const caret = this.paintGeometry(
      () => view.layout.treeCaret(view.selection.focus, this.#affinity),
      null,
    );
    if (!caret) {
      const geometry = this.#geometry;
      void awaitEditingGeometry(
        () => view.layout.treeCaret(view.selection.focus, this.#affinity),
        this.#lifetime.signal,
      )
        .then(() => {
          if (!this.#disposed && geometry === this.#geometry) this.#revealCaret();
        })
        .catch(() => {});
      return;
    }
    const x = Math.min(this.#scroll.x, caret.left);
    const y = Math.min(this.#scroll.y, caret.top);
    this.#scroll = {
      x: Math.max(0, x, caret.right - this.#viewport.width),
      y: Math.max(0, y, caret.bottom - this.#viewport.height),
    };
    this.#clampScroll();
  }

  #clampScroll(): void {
    const view = this.#presentation.view;
    if (!view) return;
    this.#scroll.x = Math.max(
      0,
      Math.min(this.#scroll.x, view.layout.width - this.#viewport.width),
    );
    this.#scroll.y = Math.max(
      0,
      Math.min(this.#scroll.y, view.layout.height - this.#viewport.height),
    );
  }

  revealCaret(): void {
    this.#check();
    this.#revealCaret();
    this.#geometry++;
    this.invalidate();
  }

  scrollBy(x: number, y: number): void {
    this.#check();
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("Invalid rich scroll");
    this.#scroll = { x: this.#scroll.x + x, y: this.#scroll.y + y };
    this.#clampScroll();
    this.#geometry++;
    this.invalidate();
  }

  /** The caret as drawn: the text's own box, not its line's. */
  caret(): Rect {
    const view = this.#current();
    const rect = view.layout.treeCaret(view.selection.focus, this.#affinity, true);
    const left = rect.left + this.#viewport.left - this.#scroll.x;
    const top = rect.top + this.#viewport.top - this.#scroll.y;
    return { ...rect, left, top, right: left + rect.width, bottom: top + rect.height };
  }

  async selectAt(x: number, y: number, extend = false) {
    const captured = this.#current();
    const geometry = this.#geometry;
    const point = await awaitEditingGeometry(
      () =>
        captured.layout.treeHit(
          x - this.#viewport.left + this.#scroll.x,
          y - this.#viewport.top + this.#scroll.y,
        ),
      this.#lifetime.signal,
    );
    return this.owner.selectFromHost((value) => {
      return promiseFrom(() => {
        this.#check();
        if (
          geometry !== this.#geometry ||
          this.#current() !== captured ||
          value.state.revision !== captured.revision
        )
          throw new Error("Native rich pointer geometry is stale");
        return { anchor: extend ? value.selection.anchor : point, focus: point };
      });
    });
  }

  /** A tree point under a viewport position, in the presentation on screen. */
  hitAt(x: number, y: number): { readonly revision: number; readonly point: RichTextTreePoint } {
    const view = this.#current();
    return {
      revision: view.revision,
      point: view.layout.treeHit(
        x - this.#viewport.left + this.#scroll.x,
        y - this.#viewport.top + this.#scroll.y,
      ),
    };
  }

  /** A selection a pointer gesture is still making. It is painted, never sent:
   * the gesture commits once, when it ends, so a drag does not re-lay the
   * document out on every move. A newer presentation drops it. */
  get provisional(): RichTextTreeSelection | null {
    const view = this.#presentation.view;
    return this.#provisional && view?.revision === this.#provisional.revision
      ? this.#provisional.selection
      : null;
  }

  setProvisional(revision: number, selection: RichTextTreeSelection | null): void {
    this.#check();
    this.#provisional = selection ? { revision, selection } : null;
    this.invalidate();
  }

  /** Shows (or, with null, hides) where a text drag would drop. A newer
   *  presentation drops it, as it does a provisional selection. */
  setDropPoint(revision: number, point: RichTextTreePoint | null): void {
    this.#check();
    this.#drop = point ? { revision, point } : null;
    this.invalidate();
  }

  /** Whether a viewport position is over the painted selection. */
  overSelection(x: number, y: number): boolean {
    const view = this.#presentation.view;
    if (!view) return false;
    const at = this.documentPoint(x, y);
    return view.layout
      .treeRanges(view.selection)
      .some(
        (rect) => at.x >= rect.left && at.x < rect.right && at.y >= rect.top && at.y < rect.bottom,
      );
  }

  /** A tree selection's painted rectangles, in document coordinates (the ones
   * `draw` takes), in the presentation on screen; none before one exists. */
  rangeRects(selection: RichTextTreeSelection): readonly Rect[] {
    const view = this.#presentation.view;
    return view ? view.layout.treeRanges(selection) : [];
  }

  /** Retain the presented layout while Find fills its own rectangle cache. */
  async prepareRanges(
    selections: readonly RichTextTreeSelection[],
  ): Promise<readonly (readonly Rect[])[]> {
    const lease = this.#presentation.lease();
    if (!lease) return [];
    try {
      const layout = lease.view.layout;
      const ranges = layout.prepareRanges
        ? await layout.prepareRanges(selections, this.#lifetime.signal)
        : selections.map((selection) => layout.treeRanges(selection));
      // Find may replace a failed paragraph after installation. Its shorter
      // document must also bring a viewport at the old bottom back into range.
      if (!this.#disposed) this.#clampScroll();
      return ranges;
    } finally {
      lease.release();
    }
  }

  /** The embedded objects of the presentation on screen, their art's boxes in
   * the viewport's coordinates, with the presentation's revision. */
  objectBoxes(): {
    readonly revision: number;
    readonly boxes: readonly { readonly path: readonly number[]; readonly rect: Rect }[];
  } | null {
    const view = this.#presentation.view;
    if (!view || this.resizePending) return null;
    const dx = this.#viewport.left - this.#scroll.x,
      dy = this.#viewport.top - this.#scroll.y;
    return {
      revision: view.revision,
      boxes: view.layout.objects.map(({ path, left, top, width, height }) => ({
        path,
        rect: {
          left: left + dx,
          top: top + dy,
          width,
          height,
          right: left + dx + width,
          bottom: top + dy + height,
        },
      })),
    };
  }

  /** A viewport position in document coordinates (`rangeRects`'). */
  documentPoint(x: number, y: number): { readonly x: number; readonly y: number } {
    return {
      x: x - this.#viewport.left + this.#scroll.x,
      y: y - this.#viewport.top + this.#scroll.y,
    };
  }

  /** Keep a viewport position in view while dragging past an edge. */
  scrollTowards(x: number, y: number): void {
    const box = this.#viewport;
    const dx = x < box.left ? x - box.left : x > box.right ? x - box.right : 0;
    const dy = y < box.top ? y - box.top : y > box.bottom ? y - box.bottom : 0;
    if (dx || dy) this.scrollBy(dx, dy);
  }

  /** Native keyboard geometry, serialized behind prior input by the shared
   * owner. The input adapter retains x/affinity for a run of vertical keys. */
  async moveVertical(direction: -1 | 1, extend = false, desiredX?: number, affinity?: -1 | 1) {
    const { snapshot, position } = await this.#navigate(
      (view, point) => {
        // A run of vertical moves keeps the x the first one started from. It is
        // read and written inside the owner's queue, so presses queued behind an
        // unfinished move still share it; any other presentation clears it.
        const next = view.layout.treeVertical(
          point,
          direction,
          desiredX ?? this.#stickyX ?? undefined,
          affinity ?? this.#affinity,
        );
        this.#stickyX = next.x;
        return next;
      },
      extend,
      true,
    );
    return { snapshot, x: position.x, affinity: position.affinity };
  }

  /** Left/Right keys keep their physical direction down to the layout, where
   * the paragraph's base direction resolves it. */
  async moveHorizontal(
    physical: "left" | "right",
    granularity: "character" | "word",
    extend = false,
  ) {
    const { snapshot, position } = await this.#navigate(
      (view, point) => view.layout.treeHorizontal(point, physical, granularity, this.#affinity),
      extend,
    );
    return { snapshot, affinity: position.affinity };
  }

  async moveLineEdge(physical: "left" | "right", extend = false) {
    const { snapshot, position } = await this.#navigate(
      (view, point) => view.layout.treeLineEdge(point, physical, this.#affinity),
      extend,
    );
    return { snapshot, affinity: position.affinity };
  }

  async moveBoundary(kind: "line" | "paragraph" | "document", direction: -1 | 1, extend = false) {
    const { snapshot, position } = await this.#navigate(
      (view, point) => view.layout.treeBoundary(point, kind, direction, this.#affinity),
      extend,
    );
    return { snapshot, affinity: position.affinity };
  }

  async #navigate<T extends { readonly point: RichTextTreePoint; readonly affinity: -1 | 1 }>(
    resolve: (view: SkiaRichView, point: RichTextTreePoint) => T,
    extend: boolean,
    vertical = false,
  ) {
    this.#check();
    let position!: T;
    let pending: NavigationPlacement | null = null;
    try {
      const snapshot = await this.owner.selectFromHost(async (value) => {
        const view = this.#current();
        if (view.revision !== value.state.revision)
          throw new Error("Native rich navigation requires the current presentation");
        const next = await awaitEditingGeometry(
          () => resolve(view, value.selection.focus),
          this.#lifetime.signal,
        );
        position = next;
        // The shared selection transaction advances revision once. Install its
        // affinity with that presentation, before later queued input reads it.
        // Resizing/scrolling invalidates the originating geometry; a late
        // promise completion never writes into a replacement presentation.
        pending = {
          revision: value.state.revision + 1,
          geometry: this.#geometry,
          affinity: next.affinity,
          vertical,
        };
        this.#navigation = pending;
        return { anchor: extend ? value.selection.anchor : next.point, focus: next.point };
      });
      this.#check();
      return { snapshot, position };
    } finally {
      if (this.#navigation === pending) this.#navigation = null;
    }
  }

  /** The presented document's size, or null before the first layout. */
  /** The presented document alone (no selection, caret or scroll), as one
   *  picture an export draws in parts: its size, its rows drawn with their
   *  top left at `x`, `y`, and whether it is still the one presented (a
   *  later presentation replaces it, and with it the layout it draws). */
  /** The document as it is presented now, held drawable until `release`
   *  whatever is presented after it (`SkiaRichPresentation.lease`). */
  documentPicture(): {
    readonly width: number;
    readonly height: number;
    readonly draw: (
      canvas: SkiaCanvas,
      x: number,
      y: number,
      visible: { readonly top: number; readonly bottom: number },
    ) => void;
    readonly release: () => void;
    readonly ready: (visible: { top: number; bottom: number }) => boolean;
    /** Spans a page must not end inside: its lines, and its objects. */
    readonly unbreakable: readonly { readonly top: number; readonly bottom: number }[];
    /** Where a range of the document is drawn. */
    readonly rangeRects: (range: RichTextTreeSelection) => readonly Rect[];
  } | null {
    this.#check();
    const lease = this.#presentation.lease();
    if (!lease) return null;
    const { layout } = lease.view;
    try {
      layout.assertExportable?.();
    } catch (error) {
      lease.release();
      throw error;
    }
    return {
      width: layout.width,
      height: layout.height,
      draw: (canvas, x, y, visible) => {
        layout.assertExportable?.();
        layout.drawBackground(this.kit, canvas, x, y, visible);
        layout.draw(canvas, x, y, visible, this.kit);
      },
      release: lease.release,
      ready: (visible) => layout.paintReady?.(visible) ?? true,
      unbreakable: layout.unbreakable?.() ?? [],
      rangeRects: (range) => layout.treeRanges(range),
    };
  }

  draw(
    canvas: SkiaCanvas,
    caretColor: InputColor,
    selectionColor: InputColor,
    focused: boolean,
    highlights: readonly {
      readonly rect: Rect;
      readonly color: InputColor;
      /** Glyphs inside the mark are repainted in this colour (the current
       * find match reads in the foreground, whatever colour its text is). */
      readonly text?: InputColor;
    }[] = [],
    decoration?: (canvas: SkiaCanvas, x: number, y: number) => void,
    background: InputColor = this.kit.WHITE,
  ): void {
    this.#check();
    let view = this.#presentation.view;
    if (!view) return;
    const box = this.#viewport;
    const x = box.left - this.#scroll.x,
      y = box.top - this.#scroll.y;
    const paint = new this.kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.LTRBRect(box.left, box.top, box.right, box.bottom),
        this.kit.ClipOp.Intersect,
        false,
      );
      const visible = { top: this.#scroll.y, bottom: this.#scroll.y + box.height };
      if (view.layout.paintReady && !view.layout.paintReady(visible)) {
        // Request this viewport's tiles before deciding whether to replace the
        // painted lease. Atomic paragraph tiles never expose partial glyphs.
        view.layout.draw(canvas, x, y, visible, this.kit);
        if (!view.layout.paintReady(visible) && this.#painted) {
          paint.setColor(background);
          canvas.drawRect(this.kit.LTRBRect(box.left, box.top, box.right, box.bottom), paint);
          textMeasureTrace("rich-stale-view", {
            revision: view.revision,
            painted: this.#painted.view.revision,
            ms: performance.now() - (this.#staleSince ??= performance.now()),
          });
          view = this.#painted.view;
        }
      }
      if (view === this.#presentation.view && (view.layout.paintReady?.(visible) ?? true)) {
        if (this.#staleSince !== null) {
          textMeasureTrace("rich-stale-ended", {
            revision: view.revision,
            ms: performance.now() - this.#staleSince,
          });
          this.#staleSince = null;
        }
        if (this.#painted?.view !== view) {
          this.#painted?.release();
          this.#painted = this.#presentation.lease();
        }
      }
      const layout = view.layout;
      this.paintGeometry(() => {
        layout.drawBackground(this.kit, canvas, x, y, visible);
      }, undefined);
      for (const { rect, color } of highlights) {
        paint.setColor(color);
        canvas.drawRect(
          this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
          paint,
        );
      }
      const selection =
        view === this.#presentation.view ? (this.provisional ?? view.selection) : view.selection;
      const ranges = this.paintGeometry(() => layout.treeRanges(selection), []);
      paint.setColor(selectionColor);
      for (const rect of ranges)
        canvas.drawRect(
          this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
          paint,
        );
      view.layout.draw(canvas, x, y, visible, this.kit);
      decoration?.(canvas, x, y);
      for (const { rect, text } of highlights) {
        if (!text) continue;
        // Draw the document again inside the mark through a filter that keeps
        // each glyph's coverage and replaces its colour.
        const filter = this.kit.ColorFilter.MakeBlend(text, this.kit.BlendMode.SrcIn);
        const layer = new this.kit.Paint();
        canvas.save();
        try {
          canvas.clipRect(
            this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
            this.kit.ClipOp.Intersect,
            false,
          );
          layer.setColorFilter(filter);
          canvas.saveLayer(layer);
          view.layout.draw(canvas, x, y, visible, this.kit);
          canvas.restore();
        } finally {
          canvas.restore();
          layer.delete();
          filter.delete();
        }
      }
      const { anchor, focus } = selection;
      const collapsed =
        anchor.offset === focus.offset &&
        anchor.path.length === focus.path.length &&
        anchor.path.every((part, index) => part === focus.path[index]);
      if (focused && collapsed) {
        const rect = this.paintGeometry(
          () =>
            this.caretStyle === "bar"
              ? layout.treeCaret(selection.focus, this.#affinity, true)
              : (layout.treeCaretCell?.(selection.focus, this.#affinity) ??
                layout.treeCaret(selection.focus, this.#affinity, true)),
          null,
        );
        if (rect) {
          const shape = textCaretRect(
            rect,
            this.caretStyle,
            rect.width > 1 ? rect.width : rect.height / 2,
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
            caretColor,
            background,
            () => {
              layout.draw(canvas, x, y, visible, this.kit);
            },
          );
        }
      }
      const drop = this.#drop;
      if (drop && drop.revision === view.revision) {
        const rect = this.paintGeometry(
          () => layout.treeCaret(drop.point, this.#affinity, true),
          null,
        );
        if (rect) {
          paint.setColor(caretColor);
          canvas.drawRect(
            this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
            paint,
          );
        }
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    this.#lifetime.abort(this.#retired);
    this.#painted?.release();
    this.#painted = null;
    return this.#presentation.dispose();
  }
}
