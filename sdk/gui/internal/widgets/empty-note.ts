// A record-driven widget's own empty state (G2): a dim, italic note centred
// over its content area while it has nothing to show ("No properties", "No
// tabs"). It is the widget's, so it reads the same in a made app as on a
// designer's form. It is off until the caller — or a dropped control's
// designer default — gives it text, and until then it is not even a child:
// a widget nobody asked for a note keeps exactly the tree it had.

import { computed, root, signal, type ReadSignal } from "../../../std/signal.ts";
import { EmptyState } from "./empty-state.ts";
import type { Widget } from "./widget.ts";

export class EmptyNote {
  readonly #text = signal("");
  readonly #isEmpty: () => boolean;
  readonly #attach: (note: Widget) => void;
  #widget: EmptyState | null = null;

  /** `attach` puts the note, the first time it has text, in a positioned
   *  host over the content (it is placed absolutely, centred). */
  constructor(isEmpty: () => boolean, attach: (note: Widget) => void) {
    this.#isEmpty = isEmpty;
    this.#attach = attach;
  }

  set(text: string): void {
    this.#text.set(text);
    if (text === "" || this.#widget) return;
    // The note's bindings live as long as the note, not as long as the
    // reactive scope that first gave it text: a `bindEmpty` effect that runs
    // again (a palette's search changing) would otherwise end them, leaving
    // the note frozen shown or hidden.
    const widget = root((dispose) => {
      const shown = computed(() => this.#isEmpty() && this.#text.get() !== "");
      return new EmptyState(undefined, { variant: "overlay" })
        .bindText(this.#text)
        .bindVisible(shown)
        .own(dispose);
    });
    this.#widget = widget;
    this.#attach(widget);
  }

  get(): string {
    return this.#text.get();
  }

  /** The text, as a signal. */
  get text(): ReadSignal<string> {
    return this.#text;
  }

  /** The note once it has had text, else nothing: what a host that
   *  rebuilds its children puts back after them. */
  get children(): readonly Widget[] {
    return this.#widget ? [this.#widget] : [];
  }
}
