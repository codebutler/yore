import type { InputColor, SkiaApi, SkiaCanvas } from "./skia-api.ts";
import type { PrepareRichEditingHost, RichEditingHost } from "./rich-editing-host.ts";
import type { RichTextTreePresentation } from "./rich-text-contract.ts";
import type { SkiaRichDocument } from "./skia-rich-document.ts";
import { SkiaRichPresentation } from "./skia-rich-presentation.ts";
import type { Rect } from "./types.ts";

/** Native viewport over the toolkit's rich editing owner. Document layout is
 * supplied by the profile compiler; this surface owns only shapes, scrolling
 * and input geometry. Mount retirement still belongs to the toolkit. */
export class SkiaRichSurface {
  readonly owner: RichEditingHost;
  readonly #presentation: SkiaRichPresentation;
  readonly #widths = new WeakMap<object, number>();
  readonly #retired = new Error("Native rich surface is retired");
  #viewport: Rect;
  #scroll = { x: 0, y: 0 };
  #geometry = 0;
  #opened = false;
  #disposed = false;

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
        install();
        this.#geometry++;
        this.#revealCaret();
        this.invalidate();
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
    this.#viewport = next;
    this.#geometry++;
    if (this.#opened) await (resized ? this.owner.refreshPresentation() : this.owner.flush());
    this.#check();
    this.#revealCaret();
    this.invalidate();
  }

  #current() {
    this.#check();
    const view = this.#presentation.view;
    if (!view) throw new Error("Native rich surface has no presentation");
    if (this.#widths.get(view.layout) !== this.#viewport.width)
      throw new Error("Native rich surface resize is pending");
    return view;
  }

  #revealCaret(): void {
    const view = this.#presentation.view;
    if (!view) return;
    const caret = view.layout.treeCaret(view.selection.focus);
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

  scrollBy(x: number, y: number): void {
    this.#check();
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError("Invalid rich scroll");
    this.#scroll = { x: this.#scroll.x + x, y: this.#scroll.y + y };
    this.#clampScroll();
    this.#geometry++;
    this.invalidate();
  }

  caret(): Rect {
    const view = this.#current();
    const rect = view.layout.treeCaret(view.selection.focus);
    const left = rect.left + this.#viewport.left - this.#scroll.x;
    const top = rect.top + this.#viewport.top - this.#scroll.y;
    return { ...rect, left, top, right: left + rect.width, bottom: top + rect.height };
  }

  selectAt(x: number, y: number, extend = false) {
    const captured = this.#current();
    const geometry = this.#geometry;
    const point = captured.layout.treeHit(
      x - this.#viewport.left + this.#scroll.x,
      y - this.#viewport.top + this.#scroll.y,
    );
    return this.owner.selectFromHost(async (value) => {
      this.#check();
      if (
        geometry !== this.#geometry ||
        this.#current() !== captured ||
        value.state.revision !== captured.revision
      )
        throw new Error("Native rich pointer geometry is stale");
      return { anchor: extend ? value.selection.anchor : point, focus: point };
    });
  }

  draw(
    canvas: SkiaCanvas,
    caretColor: InputColor,
    selectionColor: InputColor,
    focused: boolean,
  ): void {
    this.#check();
    const view = this.#presentation.view;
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
      const ranges = view.layout.treeRanges(view.selection);
      paint.setColor(selectionColor);
      for (const rect of ranges)
        canvas.drawRect(
          this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
          paint,
        );
      view.layout.draw(canvas, x, y, { top: this.#scroll.y, bottom: this.#scroll.y + box.height });
      const { anchor, focus } = view.selection;
      const collapsed =
        anchor.offset === focus.offset &&
        anchor.path.length === focus.path.length &&
        anchor.path.every((part, index) => part === focus.path[index]);
      if (focused && collapsed) {
        const rect = view.layout.treeCaret(view.selection.focus);
        paint.setColor(caretColor);
        canvas.drawRect(
          this.kit.LTRBRect(x + rect.left, y + rect.top, x + rect.right, y + rect.bottom),
          paint,
        );
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }

  dispose(): Promise<void> {
    this.#disposed = true;
    return this.#presentation.dispose();
  }
}
