import type { SkiaRichDocument } from "./skia-rich-document.ts";
import type { RichTextTreePresentation } from "./rich-text-contract.ts";
import { awaitRichEditingGeometry as awaitEditingGeometry } from "./skia-editing-proxy.ts";

type Layout = Partial<Pick<SkiaRichDocument, "treeCaretCell">> &
  Pick<
    SkiaRichDocument,
    | "width"
    | "height"
    | "treeCaret"
    | "treeRanges"
    | "treeHit"
    | "treeVertical"
    | "treeHorizontal"
    | "treeLineEdge"
    | "treeBoundary"
    | "draw"
    | "drawBackground"
    | "objects"
    | "dispose"
  > &
  Partial<
    Pick<SkiaRichDocument, "paintReady" | "assertExportable" | "prepareRanges" | "unbreakable">
  >;

export interface SkiaRichView {
  readonly revision: number;
  readonly selection: RichTextTreePresentation["selection"];
  readonly layout: Layout;
}

/** Owns native shapes for shared editing presentations. It owns no document,
 * selection mutations, input queue or history. The shared owner decides when
 * a prepared view commits and aborts each superseded presentation. */
export class SkiaRichPresentation {
  readonly #retired = new Error("Native rich presentation is retired");
  readonly #controllers = new Set<AbortController>();
  readonly #pending = new Set<Promise<() => void>>();
  readonly #retirementFailures: unknown[] = [];
  #view: SkiaRichView | null = null;
  // Layouts a reader holds past their presentation (an export's pages): a
  // superseded one is disposed when its last lease ends, not before.
  readonly #leases = new Map<Layout, number>();
  readonly #deferred = new Set<Layout>();
  #disposed = false;
  #disposal: Promise<void> | null = null;

  constructor(
    private readonly prepareLayout: (
      value: RichTextTreePresentation,
      signal: AbortSignal,
    ) => Promise<Layout>,
  ) {}

  /** Geometry and its worker revision must be observed together. */
  get view(): SkiaRichView | null {
    if (this.#disposed) throw this.#retired;
    this.#checkRetirement();
    return this.#view;
  }

  prepare(value: RichTextTreePresentation, signal: AbortSignal): Promise<() => void> {
    if (this.#disposed) return Promise.reject(this.#retired);
    // Preserve the original native cancellation or operation failure identity for the owner.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (signal.aborted) return Promise.reject(signal.reason);
    const controller = new AbortController();
    const cancel = () => {
      controller.abort(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    this.#controllers.add(controller);
    const selection = Object.freeze({
      anchor: Object.freeze({ ...value.selection.anchor, path: [...value.selection.anchor.path] }),
      focus: Object.freeze({ ...value.selection.focus, path: [...value.selection.focus.path] }),
    });
    const captured = Object.freeze({ ...value, selection });
    let layout: Layout | null = null;
    let installed: SkiaRichView | null = null;
    let committed = false;
    const release = () => {
      signal.removeEventListener("abort", cancel);
      this.#controllers.delete(controller);
      if (installed && this.#view === installed) this.#view = null;
      const owned = layout;
      layout = null;
      if (owned && this.#leases.has(owned)) this.#deferred.add(owned);
      else owned?.dispose();
    };
    const retire = () => {
      try {
        release();
      } catch (error) {
        // Abort listeners cannot return an awaited rejection. Retirement is
        // owned here and reported by dispose(), never silently discarded.
        this.#retirementFailures.push(error);
      }
    };
    controller.signal.addEventListener("abort", retire, { once: true });
    const isAborted = () => controller.signal.aborted;
    const run = async () => {
      try {
        if (isAborted()) throw controller.signal.reason;
        const preparedLayout = await this.prepareLayout(captured, controller.signal);
        layout = preparedLayout;
        if (isAborted()) throw controller.signal.reason;
        this.#checkRetirement();
        // Validate selection against the shaped tree before publishing any
        // geometry, so a malformed presentation cannot replace a valid view.
        await Promise.all([
          awaitEditingGeometry(() => preparedLayout.treeCaret(selection.focus), controller.signal),
          awaitEditingGeometry(
            () => preparedLayout.treeCaret(selection.focus, 1, true),
            controller.signal,
          ),
          awaitEditingGeometry(() => preparedLayout.treeRanges(selection), controller.signal),
        ]);
        installed = Object.freeze({ revision: captured.revision, selection, layout });
        return () => {
          if (controller.signal.aborted) throw controller.signal.reason;
          if (this.#disposed) throw this.#retired;
          this.#checkRetirement();
          if (committed) throw new Error("Native rich presentation already committed");
          if (this.#view && this.#view.revision > captured.revision)
            throw new Error("Native rich presentation has a stale revision");
          committed = true;
          this.#view = installed;
        };
      } catch (error) {
        controller.signal.removeEventListener("abort", retire);
        try {
          release();
        } catch (cleanup) {
          this.#retirementFailures.push(cleanup);
          throw new AggregateError([error, cleanup], "Native rich preparation retirement failed");
        }
        throw error;
      }
    };
    // Admit work before invoking host code, which may synchronously close its
    // window and reenter disposal from inside the shaping callback.
    const task = Promise.resolve().then(run);
    this.#pending.add(task);
    void task.then(
      () => this.#pending.delete(task),
      () => this.#pending.delete(task),
    );
    return task;
  }

  /** Keep the current view's layout drawable until `release`, even after a
   *  newer presentation replaces it or the presentation is disposed: a
   *  reader that spans several tasks (an export) sees one version of the
   *  document. Null when nothing is presented. */
  lease(): { readonly view: SkiaRichView; readonly release: () => void } | null {
    const view = this.view;
    if (!view) return null;
    const layout = view.layout;
    this.#leases.set(layout, (this.#leases.get(layout) ?? 0) + 1);
    let released = false;
    return {
      view,
      release: () => {
        if (released) return;
        released = true;
        const leases = this.#leases.get(layout);
        if (leases === undefined) throw new Error("Rich presentation layout lease is missing");
        const count = leases - 1;
        if (count > 0) {
          this.#leases.set(layout, count);
          return;
        }
        this.#leases.delete(layout);
        if (this.#deferred.delete(layout)) layout.dispose();
      },
    };
  }

  #checkRetirement(): void {
    if (this.#retirementFailures.length === 1) throw this.#retirementFailures[0];
    if (this.#retirementFailures.length)
      throw new AggregateError(this.#retirementFailures, "Native rich shape retirement failed");
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    let complete!: () => void;
    let reject!: (reason: unknown) => void;
    this.#disposal = new Promise<void>((resolve, fail) => {
      complete = resolve;
      reject = fail;
    });
    this.#disposed = true;
    for (const controller of this.#controllers) {
      try {
        controller.abort(this.#retired);
      } catch (error) {
        this.#retirementFailures.push(error);
      }
    }
    this.#view = null;
    void Promise.allSettled(this.#pending).then(() => {
      // Preparation errors belong to their operation promises. Shape release
      // failures are a separate obligation and must reach awaited teardown.
      try {
        this.#checkRetirement();
        complete();
      } catch (error) {
        reject(error);
      }
    });
    return this.#disposal;
  }
}
