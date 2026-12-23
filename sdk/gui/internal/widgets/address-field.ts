// Retained AddressField widget: an address shown as clickable breadcrumbs
// that turns into a text field to type one, with a completion list under it.
// Filer's path (`sdk/system/files/path-field.ts`) and Surf's web address are
// both one, and a Wren program places it from the Toolbox.
//
// The program owns what an address means, as state and events: it sets the
// `value`, the `crumbs` it reads as (a slash path's parts unless given) and
// the `completions` for what is typed (`onInput`), and hears `onNavigate`
// (a crumb pressed) and `onSubmit` (Enter, or a completion picked). Back,
// Forward and Up are the program's commands, never part of the field.
//
// Pressing the field's empty space, or the toggle at its end, starts typing;
// Escape, or leaving the field, goes back to the crumbs. While typing, the
// field's keys (Enter, Escape, the arrows through the completions) sit on the
// keyboard broker above whatever is around it, so a dialog's own Enter-is-OK
// does not take them. `localStorage["yore.gui.addressFieldDebug"]="1"` traces
// typing starting and ending (`[address-field]`).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { Style } from "../style.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { openListbox, type Listbox } from "./listbox.ts";
import { Text } from "./text.ts";
import {
  Widget,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as input,
  percent,
  transparentColor as transparent,
} from "./widget.ts";
import { Listeners } from "../listeners.ts";

const DEBUG_FLAG = "yore.gui.addressFieldDebug";
const DEBUG_TAG = "address-field";

/** One breadcrumb of an address. */
export interface AddressCrumb {
  /** What the crumb shows. */
  readonly label: string;
  /** The address a press goes to; none for one that is not a link. The last
   *  crumb is where you are, never a link. */
  readonly address?: string;
  /** Drawn right after the crumb before it, with no separator (the first
   *  folder after a "/" root). */
  readonly joined?: boolean;
  /** Kept in view however long the rest is (a web address's origin, so a
   *  long path cannot hide whose page it is). Only leading crumbs may be
   *  pinned. */
  readonly pinned?: boolean;
}

/** One row of the completion list. */
export interface AddressCompletion {
  /** The address the row fills in and submits. */
  readonly address: string;
  /** What the row shows. */
  readonly label: string;
  /** Dim text after the label (a page's title, a full address). */
  readonly detail?: string;
  /** The row's glyph, a `px-` icon name. */
  readonly icon?: string;
}

/** What an AddressField starts with. */
export interface AddressFieldOptions {
  /** The field's accessible name while typing. Default "Address". */
  readonly label?: string;
  /** The toggle's tooltip while showing crumbs. Default "Type an address". */
  readonly typeLabel?: string;
  /** The toggle's tooltip while typing. Default "Show the address". */
  readonly browseLabel?: string;
}

/** A slash path's crumbs: the root, then each part down to the last. */
export function slashCrumbs(path: string, rootLabel = "/"): AddressCrumb[] {
  const segments = path.replace(/^\/+/, "").split("/").filter(Boolean);
  const crumbs: AddressCrumb[] = [{ label: rootLabel, address: "/" }];
  let walked = "";
  segments.forEach((segment, index) => {
    walked = `${walked}/${segment}`;
    // "/" is itself the separator after the root; a named root is not.
    crumbs.push({ label: segment, address: walked, joined: index === 0 && rootLabel === "/" });
  });
  return crumbs;
}

/**
 * An address bar: the address as clickable breadcrumbs that turn into a text
 * field to type another, with completions under it. Pressing the empty space
 * after the crumbs, or the toggle at the end, starts typing.
 *
 * The program sets the `value` and, when a slash path is not how its
 * addresses read, the `crumbs`. It answers `onInput` with `completions`, and
 * goes where `onNavigate` (a crumb) and `onSubmit` (typed, or a completion)
 * say. Submitting ends typing; to refuse what was typed, start typing it again
 * with `edit(text)`.
 *
 * @example
 * ```wren
 * import "gui/address-field" for AddressField
 * import "system/files" for Files
 * var where = AddressField.new()
 * where.value = Files.folder("documents")
 * where.onNavigate {|e| where.value = e.address }
 * where.onSubmit {|e| where.value = e.text }
 * System.print(where.crumbs.count) //> 3
 * ```
 *
 * @example
 * ```ts
 * import { AddressField } from "../../sdk/gui/toolkit.ts";
 * import { folder } from "../../sdk/system/files.ts";
 * const where = new AddressField().value(folder("documents"));
 * where.onNavigate((address) => where.value(address));
 * where.onSubmit((text) => where.value(text));
 * ```
 *
 * @wren-control icon=chevron-right-2 size=280x26 min=80x22 event=Submit
 * @wren-category Common
 */
export class AddressField extends Widget {
  #label: string;
  #typeLabel: string;
  #browseLabel: string;
  #value = "";
  #crumbs: readonly AddressCrumb[] | null = null;
  #editText: string | null = null;
  #placeholder = "";
  #completions: readonly AddressCompletion[] = [];
  #editing = false;
  #selectAllOnEdit = false;
  #startText: string | null = null;
  #offKeys: (() => void) | null = null;
  #field: Input | null = null;
  #scroll: Box | null = null;
  #listbox: Listbox | null = null;
  #highlight = -1;
  #parts: Widget[] = [];
  readonly #onNavigate = new Listeners<(address: string) => void>();
  readonly #onSubmit = new Listeners<(text: string) => void>();
  readonly #onInput = new Listeners<(text: string) => void>();

  /** An empty address field; the options name its parts for assistive
   *  technology and tooltips. */
  constructor(opts: AddressFieldOptions = {}) {
    super("box");
    this.#label = opts.label ?? "Address";
    this.#typeLabel = opts.typeLabel ?? "Type an address";
    this.#browseLabel = opts.browseLabel ?? "Show the address";
    this.relative()
      .growAuto()
      .minW(0)
      .minH(24)
      .flexRow()
      .items("center")
      .padL(6)
      .padR(24)
      .padY(2)
      .uiFont()
      .boxBorder()
      .border(accent(0.35))
      .background(accent(0.06));
    this.#render();
    this.onResize((event) => {
      if (event.id === this.id && !this.#editing) this.#scrollToEnd();
    });
    this.own(() => {
      this.#leaveEdit();
    });
  }

  /**
   * Shows another address (what is being typed stays).
   *
   * @wren-design
   */
  value(address: string): this {
    if (address === this.#value) return this;
    this.#value = address;
    if (!this.#editing) this.#render();
    return this;
  }

  /** The address shown. */
  getValue(): string {
    return this.#value;
  }

  /** Follows a signal of the address (see `value`). */
  bindValue(address: ReadSignal<string>): this {
    return this.own(effect(() => this.value(address.get())));
  }

  /**
   * Sets the crumbs the address reads as, first to last. An empty list (or null) goes
   * back to the default, the parts of a slash path.
   *
   * @wren-design label=Crumbs row=formula
   */
  crumbs(list: readonly AddressCrumb[] | null): this {
    this.#crumbs = list?.length ? list : null;
    if (!this.#editing) this.#render();
    return this;
  }

  /** The crumbs shown, first to last. */
  getCrumbs(): AddressCrumb[] {
    if (this.#crumbs) return [...this.#crumbs];
    return this.#value ? slashCrumbs(this.#value) : [];
  }

  /** Follows a signal of the crumbs (see `crumbs`). */
  bindCrumbs(list: ReadSignal<readonly AddressCrumb[]>): this {
    return this.own(effect(() => this.crumbs(list.get())));
  }

  /**
   * Names the field for a screen reader while an address is typed.
   *
   * @wren-design label=Field_Label
   * @wren-default "Address"
   */
  fieldLabel(text: string): this {
    this.#label = text;
    this.#field?.ariaLabel(text);
    return this;
  }

  /** The field's name while an address is typed (`fieldLabel`). */
  getFieldLabel(): string {
    return this.#label;
  }

  /**
   * The tooltip of the button that starts typing.
   *
   * @wren-design label=Type_Label
   * @wren-default "Type an address"
   */
  typeLabel(text: string): this {
    this.#typeLabel = text;
    if (!this.#editing) this.#render();
    return this;
  }

  /** The tooltip of the button that starts typing (`typeLabel`). */
  getTypeLabel(): string {
    return this.#typeLabel;
  }

  /**
   * The tooltip of the button that goes back to the crumbs.
   *
   * @wren-design label=Browse_Label
   * @wren-default "Show the address"
   */
  browseLabel(text: string): this {
    this.#browseLabel = text;
    return this;
  }

  /** The tooltip of the button that goes back to the crumbs (`browseLabel`). */
  getBrowseLabel(): string {
    return this.#browseLabel;
  }

  /** Sets the text typing starts from, when it is not the address itself
   *  (a peer's key behind a friendly name). Empty goes back to the address. */
  editText(text: string): this {
    this.#editText = text || null;
    return this;
  }

  /** The text typing starts from ("" when it is the address itself). */
  getEditText(): string {
    return this.#editText ?? "";
  }

  /**
   * Sets the hint shown while there is no address.
   *
   * @wren-design
   */
  placeholder(text: string): this {
    this.#placeholder = text;
    if (!this.#editing) this.#render();
    this.#field?.placeholder(text);
    return this;
  }

  /** The hint shown while there is no address. */
  getPlaceholder(): string {
    return this.#placeholder;
  }

  /** Sets the completions for what is typed, best first (an answer to
   *  `onInput`). An empty list closes the list. */
  completions(list: readonly AddressCompletion[]): this {
    this.#completions = list;
    this.#highlight = -1;
    this.#renderCompletions();
    return this;
  }

  /** The completions offered for what is typed, best first. */
  getCompletions(): AddressCompletion[] {
    return [...this.#completions];
  }

  /** Whether the address is being typed. */
  isEditing(): boolean {
    return this.#editing;
  }

  /** Starts typing, with `text` (the address, or its edit text, when not
   *  given) selected. While typing, selects it all again. */
  edit(text?: string): this {
    if (this.#editing) {
      if (text !== undefined) this.#field?.value(text);
      this.#field?.selectAll();
      return this;
    }
    this.#startText = text ?? null;
    this.#enterEdit(true);
    return this;
  }

  /** Stops typing and shows the crumbs again, dropping what was typed. */
  browse(): this {
    this.#exitEdit("browse");
    return this;
  }

  /** Submits what is typed, as Enter does. False when nothing is typed. */
  submit(): boolean {
    if (!this.#editing) return false;
    this.#submitTyped();
    return true;
  }

  /**
   * A crumb was pressed: the address it goes to.
   *
   * @wren-design
   */
  onNavigate(handler: (address: string) => void): this {
    this.#onNavigate.add(handler);
    return this;
  }

  /**
   * An address was typed and entered, or a completion picked: the text.
   * Typing has ended; to refuse it, `edit(text)` again.
   *
   * @wren-design
   */
  onSubmit(handler: (text: string) => void): this {
    this.#onSubmit.add(handler);
    return this;
  }

  /**
   * What is typed changed: the text so far. Answer with `completions`.
   *
   * @wren-design
   */
  onInput(handler: (text: string) => void): this {
    this.#onInput.add(handler);
    return this;
  }

  // ── typing ────────────────────────────────────────────────────────────

  #enterEdit(selectAll: boolean): void {
    if (this.#editing) return;
    flagLog(DEBUG_FLAG, DEBUG_TAG, "enter edit", { selectAll });
    this.#editing = true;
    this.#selectAllOnEdit = selectAll;
    this.#render();
    if (this.lifecycle !== "mounted") return;
    this.#offKeys = this.requireEnvironment().services.keyboard.push(
      "address-field-edit",
      (event) => {
        if (event.kind !== "down") return;
        const count = this.#completions.length;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (!this.#listbox || count === 0) return false;
          const step = event.key === "ArrowDown" ? 1 : -1;
          this.#highlight = (this.#highlight + step + count) % count;
          this.#listbox.highlight(this.#highlight);
          return true;
        }
        if (event.key === "Enter") {
          const picked =
            this.#listbox && this.#highlight >= 0 ? this.#completions[this.#highlight] : null;
          if (picked) this.#pick(picked);
          else this.#submitTyped();
          return true;
        }
        if (event.key !== "Escape") return false;
        if (this.#listbox) this.#closeCompletions();
        else this.#exitEdit("escape");
        return true;
      },
    );
  }

  #leaveEdit(): void {
    this.#closeCompletions();
    this.#completions = [];
    this.#offKeys?.();
    this.#offKeys = null;
    this.#editing = false;
    this.#field = null;
    this.#startText = null;
  }

  #exitEdit(reason: string): void {
    if (!this.#editing) return;
    flagLog(DEBUG_FLAG, DEBUG_TAG, "exit edit", reason);
    this.#leaveEdit();
    this.#render();
  }

  #submitTyped(): void {
    const text = this.#field?.getValue().trim() ?? "";
    if (!text) {
      this.#field?.selectAll();
      return;
    }
    this.#exitEdit("submit");
    for (const handler of this.#onSubmit.values()) handler(text);
  }

  #pick(item: AddressCompletion): void {
    this.#field?.value(item.address);
    this.#submitTyped();
  }

  // ── completions ───────────────────────────────────────────────────────

  #closeCompletions(): void {
    const open = this.#listbox;
    if (!open) return;
    this.#listbox = null;
    this.#highlight = -1;
    open.close();
  }

  #renderCompletions(): void {
    const field = this.#field;
    if (!this.#editing || !field || this.#completions.length === 0) {
      this.#closeCompletions();
      return;
    }
    if (!this.#listbox) {
      if (field.lifecycle !== "mounted") return;
      const handle: Listbox = openListbox(
        // Under the field, as a browser's suggestions hang (it flips above
        // only when there is no room below). openListbox's default is above,
        // for prompts at the bottom of a window.
        { anchor: field, matchWidth: true, placement: "bottom-start" },
        this.requireEnvironment(),
      )
        .onActivate(({ index }) => {
          const item = this.#completions[index];
          if (item) this.#pick(item);
        })
        .onHover(({ index }) => {
          if (this.#highlight === index) return;
          this.#highlight = index;
          this.#listbox?.highlight(index);
        })
        .onDismiss(() => {
          if (this.#listbox !== handle) return;
          this.#listbox = null;
          this.#highlight = -1;
        });
      this.#listbox = handle;
    }
    this.#listbox
      .rows(this.#completions.map((item) => completionRow(item)))
      .highlight(this.#highlight);
  }

  // ── drawing ───────────────────────────────────────────────────────────

  #disposeParts(): void {
    for (const widget of this.#parts) widget.dispose();
    this.#parts = [];
  }

  #scrollToEnd(): void {
    const scroll = this.#scroll;
    if (!scroll) return;
    queueMicrotask(() => {
      if (scroll.lifecycle !== "mounted") return;
      // The last crumb, before the empty space that ends the strip.
      const last = scroll.childNodes.at(-2);
      if (last && last.measure().right > scroll.measure().right + 1) scroll.scrollToEnd();
    });
  }

  #toggle(): Button {
    const label = this.#editing ? this.#browseLabel : this.#typeLabel;
    const button = new Button()
      .look("ghost")
      .inlineFlex()
      .justify("center")
      .absolute()
      .top(percent(50))
      .right(3)
      .translate(0, -9)
      .w(18)
      .h(18)
      .padX(0)
      .padY(0)
      .noBorder()
      .foreground(this.#editing ? accent() : accent(0.6))
      .opacity(this.#editing ? 1 : 0)
      .hover(new Style().background(accent(0.15)))
      .active(new Style().background(accent(0.15)))
      .ariaLabel(label)
      .tooltip(label)
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => {
        if (this.#editing) this.#exitEdit("toggle");
        else this.#enterEdit(false);
      })
      .child(new Icon("text-box").w(15).h(15));
    if (!this.#editing) button.parentHover(new Style().opacity(1));
    return button;
  }

  #crumbButton(crumb: AddressCrumb, last: boolean): Button {
    const button = new Button()
      .look("ghost")
      .text(crumb.label)
      .flexNone()
      .size("inherit")
      .noBorder()
      .padX(4)
      .padY(1)
      .lineHeight("normal")
      .foreground(accent(0.95))
      .hover(new Style().underline());
    const target = crumb.address;
    if (target === undefined || last) button.enabled(false).foreground(fg(0.95)).cursor("default");
    else
      button.onClick(() => {
        this.#navigate(target);
      });
    return button;
  }

  #navigate(address: string): void {
    for (const handler of this.#onNavigate.values()) handler(address);
  }

  #add(parent: Widget, widget: Widget): void {
    parent.child(widget);
    this.#parts.push(widget);
  }

  #render(): void {
    this.#disposeParts();
    const parts = !this.#editing ? this.getCrumbs() : [];

    // Pinned leading crumbs sit before the scrolling strip.
    let pinned = 0;
    while (parts[pinned]?.pinned) pinned++;
    if (pinned > 0) {
      const lead = new Box().flexRow().items("center").gap(2).flexNone();
      parts.slice(0, pinned).forEach((crumb, index) => {
        if (index > 0 && !crumb.joined) lead.child(separator());
        lead.child(this.#crumbButton(crumb, index === parts.length - 1));
      });
      this.#add(this, lead);
    }

    // As tall as the field, so that its empty space can be pressed even when
    // every crumb is pinned beside it.
    const scroll = widgetKernel(
      new Box().growAuto().minW(0).alignSelf("stretch").flexRow().items("center").gap(2),
    )
      .layout({ overflowX: "auto", overflowY: "hidden" })
      .hideScrollbar();
    this.#add(this, scroll);
    this.#scroll = scroll;

    if (this.#editing) {
      // The whole field, text and its toggle, wears the ring while typing.
      this.background(input()).focusWithin(new Style().focusRing());
      const start = this.#startText ?? this.#editText ?? this.#value;
      const field = new Input({ bare: true })
        .growAuto()
        .wFull()
        .minW(0)
        .size("inherit")
        .letterSpacing("inherit")
        .noBorder()
        .m(0)
        .padX(0)
        .padY(0)
        .background(transparent())
        .foreground(fg(0.95))
        // The field box around it wears the ring.
        .focusStyle(new Style().focusRing("none"))
        .spellcheck(false)
        .autocorrect(false)
        .autocapitalize("none")
        .autocomplete("off")
        .ariaLabel(this.#label)
        .placeholder(this.#placeholder)
        .value(start)
        .onBlur(() => {
          this.#exitEdit("blur");
        })
        .onInput((text) => {
          for (const handler of this.#onInput.values()) handler(text);
        });
      this.#field = field;
      this.#add(scroll, field);
      this.#add(this, this.#toggle());
      const selectAll = this.#selectAllOnEdit;
      queueMicrotask(() => {
        if (field.lifecycle !== "mounted") return;
        flagLog(DEBUG_FLAG, DEBUG_TAG, "focus field");
        field.focus();
        if (selectAll) field.selectAll();
        else {
          const end = field.getValue().length;
          field.setTextSelection({ start: end, end });
        }
      });
      return;
    }

    // A focused crumb wears its own ring.
    this.background(accent(0.06)).focusWithin(new Style().focusRing("none"));
    if (parts.length === 0 && this.#placeholder) {
      this.#add(
        scroll,
        new Text(this.#placeholder).style("inline").nowrap().padX(4).foreground(fg(0.45)),
      );
    }
    parts.forEach((crumb, index) => {
      if (index < pinned) return;
      if (index > 0 && !crumb.joined) this.#add(scroll, separator());
      this.#add(scroll, this.#crumbButton(crumb, index === parts.length - 1));
    });
    // The empty space after the crumbs: pressing it starts typing. As the
    // toggle does, the press must not move focus itself, or it blurs the
    // field it just opened.
    this.#add(
      scroll,
      new Box()
        .grow()
        .minW(8)
        .alignSelf("stretch")
        .cursor("text")
        .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
        .onClick(() => {
          this.#enterEdit(true);
        }),
    );
    this.#add(this, this.#toggle());
    this.#scrollToEnd();
  }
}

function separator(): Text {
  return new Text("/").style("inline").flexNone().foreground(fg(0.45)).padX(1);
}

function completionRow(item: AddressCompletion): Widget {
  const row = new Box().flexRow().gap(6).padX(8).padY(4).items("center").minW(0);
  if (item.icon) row.child(new Icon(item.icon).w(14).h(14).flexNone());
  row.child(new Text(item.label).style("inline").flexNone().nowrap());
  if (item.detail)
    row.child(
      new Text(item.detail).style("inline").minW(0).nowrap().ellipsis().foreground(fg(0.5)),
    );
  return row;
}
