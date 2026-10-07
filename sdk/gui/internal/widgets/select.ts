// Retained Select widget (#950).

import { Style } from "../style.ts";
import type { MenuHandle, MenuItem } from "../menu-engine.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { isSelectOption, type SelectEntry } from "./select-types.ts";
import { percent, accentColor, foregroundColor } from "./widget.ts";

/**
 * A drop-down list: the user picks one of its options.
 *
 * @wren-control icon=chevron-down size=120x26 min=40x20 event=Change
 * @wren-category Lists
 */
export class Select extends Box {
  readonly #entries = signal<readonly SelectEntry[]>([]);
  readonly #value = signal("");
  readonly #open = signal(false);
  readonly #changeHandlers: Array<(value: string) => void> = [];
  readonly #label: Text;
  readonly #caret: Icon;
  #handle: MenuHandle | null = null;
  #disabled = false;
  #popupStyle: "select" | "context" = "select";
  #request = 0;

  /** Makes a drop-down list of options. */
  constructor(entries: readonly SelectEntry[] = []) {
    super("select");
    this.#label = new Text().style("inline").noPointer();
    this.#caret = new Icon("chevron-down-2")
      .absolute()
      .right(3)
      .top(percent(50))
      .mT(-7)
      .w(14)
      .h(14)
      .noPointer()
      .opacity(0.55);
    this.relative()
      .semantics({ role: "button", focusable: true, tabIndex: 0, expanded: false })
      .bindSelected(this.#open)
      .selectedStyle(new Style().outline(accentColor(0.6), 1, -1))
      .onClick((event) => this.#toggle(event.bounds))
      .onKeyEvent((event) => {
        if (
          event.kind !== "down" ||
          (event.key !== "Enter" && event.key !== " ") ||
          event.composing
        ) {
          return;
        }
        this.#toggle(this.measure());
        return { type: "consume" };
      })
      .onChangeEvent((event) => this.#pick(event.value));
    this.children([this.#label, this.#caret]);
    this.own(
      effect(() => {
        const value = this.#value.get();
        const selected = this.#entries
          .get()
          .filter(isSelectOption)
          .find((entry) => entry.value === value);
        this.#label.text(selected?.label ?? "");
      }),
    );
    this.options(entries);
    this.own(() => this.#close());
  }

  /** Open 11px disclosure chevron used by low-emphasis form selectors. */
  subtleCaret(): this {
    this.#caret
      .right(6)
      .mT(-5.5)
      .w(11)
      .h(11)
      .foreground(foregroundColor(0.55))
      .opacity(1)
      .name("chevron-down");
    return this;
  }

  /**
   * Shows the disclosure chevron (true, the default) or hides it. A dense
   * inspector (PropertyGrid) shows it on the row the user is on and nowhere
   * else.
   */
  caretVisible(on: boolean): this {
    this.#caret.hidden(!on);
    return this;
  }

  /** Whether the disclosure chevron shows. */
  isCaretVisible(): boolean {
    return !this.#caret.isHidden();
  }

  /** Follows a signal with whether the disclosure chevron shows. */
  bindCaretVisible(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.caretVisible(value.get())));
  }

  /** Preserve controls whose historical dropdown used the context-menu presentation. */
  popupStyle(value: "select" | "context"): this {
    this.#popupStyle = value;
    return this;
  }

  /** Sets the options the list offers. */
  options(entries: readonly SelectEntry[]): this {
    this.#entries.set(entries);
    const selectable = entries.filter(isSelectOption);
    const current = untrack(() => this.#value.get());
    const value = selectable.some((entry) => entry.value === current)
      ? current
      : (selectable[0]?.value ?? "");
    this.#value.set(value);
    this.control({ value });
    return this;
  }

  /** Follows a signal with the options the list offers. */
  bindOptions(entries: ReadSignal<readonly SelectEntry[]>): this {
    return this.own(effect(() => this.options(entries.get())));
  }

  /** Picks the option with this value. */
  value(value: string): this {
    this.#value.set(value);
    this.control({ value });
    return this;
  }

  /** Follows a signal with the picked option. */
  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * The user picked an option: its value.
   *
   * @wren-design
   */
  onChange(handler: (value: string) => void): this {
    this.#changeHandlers.push(handler);
    return this;
  }

  /** The picked option's value. */
  getValue(): string {
    return this.#value.get();
  }

  /** Lets the user change the pick (or, given false, greys the list out). */
  override enabled(value = true): this {
    this.#disabled = !value;
    if (!value) this.#close();
    return super
      .enabled(value)
      .semantics({ disabled: !value, focusable: value, tabIndex: value ? 0 : -1 })
      .opacity(value ? 1 : 0.55)
      .cursor(value ? "pointer" : "default")
      .pointerEvents(value ? "auto" : "none");
  }

  #close(): void {
    this.#request += 1;
    const handle = this.#handle;
    this.#handle = null;
    this.#open.set(false);
    this.semantics({ expanded: false });
    handle?.close();
  }

  #toggle(bounds: { left: number; top: number; right: number; bottom: number }): void {
    if (this.#open.get()) {
      this.#close();
      return;
    }
    if (this.#disabled) return;
    const entries = this.#entries.get();
    if (!entries.some(isSelectOption)) return;

    const request = ++this.#request;
    this.#open.set(true);
    this.semantics({ expanded: true });
    void import("../menu-engine.ts").then(({ openMenu }) => {
      if (request !== this.#request || !this.#open.get()) return;
      const items: MenuItem[] = entries.map((entry) =>
        isSelectOption(entry)
          ? {
              label: entry.label,
              trailingIconName: entry.trailingIcon?.replace(/^px-/, ""),
              current:
                this.#popupStyle === "select" ? entry.value === this.#value.get() : undefined,
              action: () => this.#pick(entry.value),
            }
          : { header: entry.header },
      );
      this.#handle = openMenu(
        {
          anchor:
            this.#popupStyle === "context" ? { ...bounds, bottom: bounds.bottom + 2 } : bounds,
          matchWidth: this.#popupStyle === "select",
          items,
          onClose: () => {
            if (request !== this.#request) return;
            this.#handle = null;
            this.#open.set(false);
            this.semantics({ expanded: false });
          },
        },
        this.requireEnvironment(),
      );
    });
  }

  #pick(value: string): void {
    if (value === this.#value.get()) return;
    this.#value.set(value);
    this.control({ value });
    for (const handler of this.#changeHandlers) handler(value);
  }
}
