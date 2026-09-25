import type { ReadSignal } from "../../../std/signal.ts";
import { effect } from "../../../std/signal.ts";
import type {
  SlidePaintLayerState,
  SlidePaintLayerChange,
} from "../../../platform/renderer/slide-contract.ts";
import { Widget } from "./widget.ts";
export type {
  SlidePaintLayerState,
  SlidePaintLayerChange,
} from "../../../platform/renderer/slide-contract.ts";

/** A single retained paint canvas. Input routing belongs to its container. */
export class SlidePaintLayer extends Widget {
  constructor(state: SlidePaintLayerState) {
    super("slide-paint-layer");
    this.configure(state).fill();
  }
  configure(value: SlidePaintLayerState): this {
    return this.content({ slidePaintLayer: { ...value } });
  }
  bindState(value: ReadSignal<SlidePaintLayerState>): this {
    return this.own(effect(() => this.configure(value.get())));
  }
  onPaintChange(fn: (change: SlidePaintLayerChange) => void): this {
    return this.onSlidePaintLayerChangeEvent((event) => fn(Object.freeze({ ...event.change })));
  }
}
