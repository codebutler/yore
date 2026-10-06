// A widget drawn as a face behind its content: GroupBox's frame, PictureBox's
// picture and drawing. The children a caller adds go in the content, never
// beside the face, so `replaceChildren` (and `each`) cannot remove it. The
// content is not positioned: a child placed absolutely measures from the
// widget's own top-left. A click is the widget's own only when it lands on
// the widget itself — its face or an empty part — not on a widget it holds.

import type { WidgetEventResponse, WidgetId } from "../../../platform/renderer/types.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Widget, type PressSample } from "./widget.ts";

type ClickHandler = (sample: PressSample) => WidgetEventResponse | void | Promise<void>;

export abstract class Framed extends Widget {
  readonly #content: Box;
  readonly #face: Widget;

  protected constructor(face: Widget, content: Box) {
    super("box");
    this.#content = content;
    this.#face = face;
    this.relative();
    // The kernel's own insert: append goes through the overridden insert.
    super.insert(face, 0);
    super.insert(content, 1);
  }

  /** The user clicked the box itself (its frame or an empty part), not a widget it holds. */
  override onClick(handler: ClickHandler): this {
    return super.onClick((sample) => (this.#own(sample.id) ? handler(sample) : undefined));
  }

  /** The user double-clicked the box itself, not a widget it holds. */
  override onDoubleClick(handler: ClickHandler): this {
    return super.onDoubleClick((sample) => (this.#own(sample.id) ? handler(sample) : undefined));
  }

  #own(id: WidgetId): boolean {
    return id === this.id || id === this.#content.id || id === this.#face.id;
  }

  override append(child: WidgetNode): this {
    this.#content.append(child);
    return this;
  }

  override insert(child: WidgetNode, index: number): this {
    this.#content.insert(child, index);
    return this;
  }

  override replaceChildren(children: readonly WidgetNode[]): this {
    this.#content.replaceChildren(children);
    return this;
  }

  override remove(child: WidgetNode): boolean {
    return this.#content.remove(child);
  }

  override clearChildren(): this {
    this.#content.clearChildren();
    return this;
  }
}
