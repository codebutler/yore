// ListRow widget infrastructure (#950).

import type { RetainedEventResponse } from "../../platform/renderer/types.ts";
import type { ReadSignal } from "../reactive.ts";
import { RetainedNode } from "../retained.ts";
import { Box } from "./box.ts";
import { type PressSample, accentColor } from "./widget.ts";

export class ListRow extends Box {
  #trailing?: RetainedNode;

  constructor(
    opts: {
      leading?: RetainedNode;
      trailing?: RetainedNode;
      selected?: ReadSignal<boolean>;
      onClick?: (sample: PressSample) => RetainedEventResponse | void | Promise<void>;
      borderBottom?: boolean;
    } = {},
  ) {
    super("list-row");
    this.flexRow()
      .items("center")
      .gap(8)
      .padY(6)
      .padX(10)
      .cursor("pointer")
      .hover((style) => style.bg(accentColor(0.1)));
    if (opts.borderBottom) this.borderBottom(accentColor(0.15));
    if (opts.leading) super.append(opts.leading);
    if (opts.selected) this.selected(opts.selected, (style) => style.bg(accentColor(0.2)));
    if (opts.onClick) this.onClick(opts.onClick);
    if (opts.trailing) {
      this.#trailing = opts.trailing;
      super.append(opts.trailing);
    }
  }

  override append(child: RetainedNode): this {
    if (this.#trailing && child !== this.#trailing) {
      return this.insert(child, this.childNodes.indexOf(this.#trailing));
    }
    return super.append(child);
  }
}
