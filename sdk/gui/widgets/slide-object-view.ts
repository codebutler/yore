import type {
  SlideObject,
  SlideMode,
  SlideTextEdit,
} from "../../platform/renderer/slide-contract.ts";
import { effect, type ReadSignal } from "../reactive.ts";
import { Widget } from "./widget.ts";

export type { SlideTextEdit } from "../../platform/renderer/slide-contract.ts";

/** Slide content shared with Play/Present. Text objects edit in place. */
export class SlideObjectView extends Widget {
  readonly #object: SlideObject;
  readonly #mode: SlideMode;
  constructor(object: SlideObject, mode: SlideMode = "author") {
    super("slide-object");
    this.#object =
      object.kind === "text"
        ? { ...object, runs: object.runs?.map((run) => ({ ...run })) }
        : { ...object };
    this.#mode = mode;
    this.editing(false);
    this.fill();
  }
  /**
   * Enter or leave in-place text editing. Leaving commits: the edit arrives
   * through `onTextEdit`, exactly as it does when focus leaves the text.
   * The container must route input here first (DesignSurface `interact`).
   */
  editing(on: boolean): this {
    return this.content({
      slideObject: {
        object: this.#object,
        mode: this.#mode,
        ...(on && this.#object.kind === "text" ? { editing: true } : {}),
      },
    });
  }
  bindEditing(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.editing(value.get())));
  }
  /** `edit.layer` is not meaningful for standalone content; the owner knows it. */
  onTextEdit(fn: (edit: SlideTextEdit) => void): this {
    return this.onSlideTextEditEvent((event) => fn(event.edit));
  }
}
