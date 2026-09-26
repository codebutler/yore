// Retained MenuButton widget (#950).

import type { MenuHandle, MenuItem } from "../../menu.ts";
import { Span } from "./span.ts";
import { ToolButton } from "./tool-button.ts";
import type { PressSample } from "./widget.ts";

export type MenuButtonItems = readonly MenuItem[] | Promise<readonly MenuItem[]>;

/** A toolbar button that owns an anchored popup menu. */
export class MenuButton extends ToolButton {
  #items: (() => MenuButtonItems) | null = null;
  #handle: MenuHandle | null = null;
  #open = false;
  #request = 0;

  constructor(label?: string) {
    super(label);
    this.child(new Span("▾").inlineFlex().mL(4).size(11).lineHeight(1).opacity(0.7));
    this.semantics({ expanded: false });
    this.onClick((event) => this.#toggle(event));
    this.own(() => this.#close());
  }

  menu(items: () => MenuButtonItems): this {
    this.#items = items;
    return this;
  }

  #setOpen(open: boolean): void {
    this.#open = open;
    this.semantics({ expanded: open });
  }

  #close(): void {
    this.#request += 1;
    const handle = this.#handle;
    this.#handle = null;
    this.#setOpen(false);
    handle?.close();
  }

  async #toggle(event: PressSample): Promise<void> {
    if (this.#open) {
      this.#close();
      return;
    }
    if (!this.#items || this.snapshot().state.control.enabled === false) return;

    const request = ++this.#request;
    const items = await this.#items();
    if (request !== this.#request || items.length === 0) return;

    this.#setOpen(true);
    const { openMenu } = await import("../../menu.ts");
    if (request !== this.#request || !this.#open) return;
    this.#handle = openMenu(
      {
        anchor: event.bounds,
        items: [...items],
        onClose: () => {
          if (request !== this.#request) return;
          this.#handle = null;
          this.#setOpen(false);
        },
      },
      this.requireEnvironment(),
    );
  }
}
