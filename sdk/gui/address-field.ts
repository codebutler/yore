// The address field: an address shown as clickable breadcrumbs that turns
// into a text field to type one, with a completion list under it. Filer's
// path (`sdk/system/files/path-field.ts`) and Surf's web address are both
// one. The host says what an address means: how it splits into crumbs, what
// typing it completes to, and whether a typed address is accepted. Back,
// Forward and Up are the host's commands, never part of the field.
//
// Pressing the field's empty space, or the toggle at its end, starts typing;
// Escape, or leaving the field, goes back to the crumbs. While typing, the
// field's keys (Enter, Escape, the arrows through the completions) sit on the
// keyboard broker above whatever is around it, so a dialog's own Enter-is-OK
// does not take them. This is a public module but not a Wren service: Wren
// cannot express that key handling yet.

import { environmentOf } from "./environment.ts";
import {
  Box,
  Icon,
  Input,
  Listbox,
  percent,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as input,
  transparentColor as transparent,
  Widget,
  Style,
  Text,
  Button,
  openListbox,
} from "./toolkit.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { flagLog } from "../platform/perf-debug.ts";

const DEBUG_FLAG = "yore.gui.addressFieldDebug";
const DEBUG_TAG = "address-field";

/** One breadcrumb of an address. */
export interface AddressCrumb {
  /** What the crumb shows. */
  readonly label: string;
  /** The address a press goes to; null for one that is not a link (where
   *  you are now). */
  readonly address: string | null;
  /** Drawn right after the crumb before it, with no separator (the first
   *  folder after a "/" root). */
  readonly joined?: boolean;
  /** Kept in view however long the rest is: it never scrolls away (a web
   *  address's origin, so a long path cannot hide whose page it is). Only
   *  leading crumbs may be pinned. */
  readonly pinned?: boolean;
}

/** One row of the completion list. */
export interface AddressCompletion {
  /** The address the row fills in and goes to. */
  readonly address: string;
  /** What the row shows. */
  readonly label: string;
  /** Dim text after the label (a page's title, a full address). */
  readonly detail?: string;
  /** The row's glyph, a `px-` icon name. */
  readonly icon?: string;
}

export interface AddressFieldOptions {
  /** The address shown. */
  value?: string;
  /** The crumbs an address is drawn as, first to last. */
  crumbs(value: string): readonly AddressCrumb[];
  /** A crumb was pressed. */
  onNavigate(address: string): void;
  /** A typed address (or a picked completion) was entered. Answer false to
   *  refuse it: the text stays, selected, for another try. */
  accept(text: string): boolean | Promise<boolean>;
  /** The completions for what is typed so far, best first. */
  complete?(text: string): readonly AddressCompletion[] | Promise<readonly AddressCompletion[]>;
  /** The text typing starts from (the address itself unless given). */
  editText?(value: string): string;
  /** Shown while there is no address. */
  placeholder?: string;
  /** The field's accessible name while typing ("Address" unless given). */
  label?: string;
  /** The toggle's tooltips, crumbs ⇄ typing. */
  typeLabel?: string;
  browseLabel?: string;
}

export class AddressField extends Widget {
  #impl: AddressFieldImpl;

  constructor(options: AddressFieldOptions) {
    super("box");
    this.#impl = initializeAddressField(this, options);
  }

  /** Show another address (a typed address keeps being typed). */
  setValue(value: string): void {
    this.#impl.setValue(value);
  }

  /** Whether the field is being typed in. */
  isEditing(): boolean {
    return this.#impl.isEditing();
  }

  /** Start typing, with the address selected. */
  edit(): void {
    this.#impl.edit();
  }

  /** Enter what is typed, as Enter does. False when nothing is being typed. */
  commit(): boolean {
    return this.#impl.commit();
  }
}

interface AddressFieldImpl {
  setValue(value: string): void;
  isEditing(): boolean;
  edit(): void;
  commit(): boolean;
}

function initializeAddressField(
  root: AddressField,
  {
    value = "",
    crumbs,
    onNavigate,
    accept,
    complete,
    editText = (current) => current,
    placeholder = "",
    label = "Address",
    typeLabel = "Type an address",
    browseLabel = "Show the address",
  }: AddressFieldOptions,
): AddressFieldImpl {
  let current = value;
  let editMode = false;
  let selectAllOnEdit = false;
  let offEdit: (() => void) | null = null;
  let fieldWidget: Input | null = null;
  let scrollWidget: Box | null = null;
  let listbox: Listbox | null = null;
  let completions: readonly AddressCompletion[] = [];
  let highlightIndex = -1;
  let completionToken = 0;

  const box = root
    .relative()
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

  function closeCompletions(): void {
    const open = listbox;
    if (!open) return;
    flagLog(DEBUG_FLAG, DEBUG_TAG, "close completions", open.id);
    listbox = null;
    completions = [];
    highlightIndex = -1;
    open.close();
  }

  function dismissCompletions(handle: Listbox): void {
    if (listbox !== handle) return;
    listbox = null;
    completions = [];
    highlightIndex = -1;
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

  function acceptCompletion(item: AddressCompletion): void {
    closeCompletions();
    fieldWidget?.value(item.address);
    void commitInput();
  }

  function renderCompletions(): void {
    if (completions.length === 0 || !fieldWidget) {
      closeCompletions();
      return;
    }
    if (!listbox) {
      const handle: Listbox = openListbox(
        { anchor: fieldWidget, matchWidth: true },
        environmentOf(fieldWidget),
      )
        .onActivate(({ index }) => {
          const item = completions[index];
          if (item) acceptCompletion(item);
        })
        .onHover(({ index }) => {
          if (highlightIndex === index) return;
          highlightIndex = index;
          listbox?.highlight(index);
        })
        .onDismiss(() => dismissCompletions(handle));
      listbox = handle;
      flagLog(DEBUG_FLAG, DEBUG_TAG, "open completions", {
        id: handle.id,
        count: completions.length,
      });
    }
    listbox.rows(completions.map(completionRow)).highlight(highlightIndex);
  }

  async function updateCompletions(): Promise<void> {
    const token = ++completionToken;
    if (!complete) return;
    const text = fieldWidget?.getValue() ?? "";
    let found: readonly AddressCompletion[];
    try {
      found = await complete(text);
    } catch {
      found = [];
    }
    if (token !== completionToken || !editMode) return;
    completions = found;
    highlightIndex = -1;
    renderCompletions();
  }

  function enterEdit(selectAll: boolean): void {
    if (editMode) return;
    flagLog(DEBUG_FLAG, DEBUG_TAG, "enter edit", { selectAll });
    editMode = true;
    selectAllOnEdit = selectAll;
    render();
    offEdit = environmentOf(root).services.keyboard.push("address-field-edit", (event) => {
      if (event.kind !== "down") return;
      if (event.key === "ArrowDown") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex + 1) % completions.length;
        listbox.highlight(highlightIndex);
        return true;
      }
      if (event.key === "ArrowUp") {
        if (!listbox || completions.length === 0) return false;
        highlightIndex = (highlightIndex - 1 + completions.length) % completions.length;
        listbox.highlight(highlightIndex);
        return true;
      }
      if (event.key === "Enter") {
        const picked = listbox && highlightIndex >= 0 ? completions[highlightIndex] : null;
        if (picked) acceptCompletion(picked);
        else void commitInput();
        return true;
      }
      if (event.key !== "Escape") return false;
      if (listbox) closeCompletions();
      else exitEdit("escape");
      return true;
    });
  }

  function leaveEdit(): void {
    closeCompletions();
    completionToken++;
    offEdit?.();
    offEdit = null;
    editMode = false;
    fieldWidget = null;
  }

  function exitEdit(reason: string): void {
    if (!editMode) return;
    flagLog(DEBUG_FLAG, DEBUG_TAG, "exit edit", reason);
    leaveEdit();
    render();
  }

  async function commitInput(): Promise<void> {
    const field = fieldWidget;
    if (!field) return;
    const text = field.getValue().trim();
    let accepted = false;
    try {
      accepted = !!text && (await accept(text));
    } catch {
      accepted = false;
    }
    if (!accepted) {
      if (fieldWidget === field) field.selectAll();
      return;
    }
    if (!editMode) return;
    leaveEdit();
    render();
  }

  function makeEditToggle(): Button {
    const toggleLabel = editMode ? browseLabel : typeLabel;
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
      .foreground(editMode ? accent() : accent(0.6))
      .opacity(editMode ? 1 : 0)
      .hover(new Style().background(accent(0.15)))
      .active(new Style().background(accent(0.15)))
      .ariaLabel(toggleLabel)
      .tooltip(toggleLabel)
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => (editMode ? exitEdit("toggle") : enterEdit(false)))
      .child(new Icon("text-box").w(15).h(15));
    if (!editMode) button.parentHover(new Style().opacity(1));
    return button;
  }

  let partWidgets: Widget[] = [];
  function disposeParts(): void {
    for (const widget of partWidgets) widget.dispose();
    partWidgets = [];
  }

  function scrollToEnd(): void {
    const scroll = scrollWidget;
    if (!scroll) return;
    queueMicrotask(() => {
      if (scroll.lifecycle !== "mounted") return;
      // The last crumb, before the empty space that ends the strip.
      const last = scroll.childNodes.at(-2);
      if (last && last.measure().right > scroll.measure().right + 1) scroll.scrollToEnd();
    });
  }

  function separatorText(): Text {
    return new Text("/").style("inline").flexNone().foreground(fg(0.45)).padX(1);
  }

  function crumbButton(crumb: AddressCrumb, last: boolean): Button {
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
    if (target === null || last) button.enabled(false).foreground(fg(0.95)).cursor("default");
    else button.onClick(() => onNavigate(target));
    return button;
  }

  function render(): void {
    disposeParts();

    // Pinned leading crumbs sit before the scrolling strip.
    const parts = !editMode && current ? crumbs(current) : [];
    let pinnedCount = 0;
    while (parts[pinnedCount]?.pinned) pinnedCount++;
    if (pinnedCount > 0) {
      const lead = new Box().flexRow().items("center").gap(2).flexNone();
      parts.slice(0, pinnedCount).forEach((crumb, index) => {
        if (index > 0 && !crumb.joined) lead.child(separatorText());
        lead.child(crumbButton(crumb, pinnedCount === parts.length && index === pinnedCount - 1));
      });
      box.child(lead);
      partWidgets.push(lead);
    }

    const scroll = widgetKernel(new Box().growAuto().minW(0).flexRow().items("center").gap(2))
      .layout({ overflowX: "auto", overflowY: "hidden" })
      .hideScrollbar();
    box.child(scroll);
    partWidgets.push(scroll);
    scrollWidget = scroll;

    if (editMode) {
      // The whole field, text and its toggle, wears the ring while typing.
      box.background(input()).focusWithin(new Style().focusRing());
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
        .autocapitalize("none")
        .autocomplete("off")
        .ariaLabel(label)
        .placeholder(placeholder)
        .value(editText(current))
        .onBlur(() => exitEdit("blur"))
        .onInput(() => void updateCompletions());
      fieldWidget = field;
      scroll.child(field);
      partWidgets.push(field);

      const toggle = makeEditToggle();
      box.child(toggle);
      partWidgets.push(toggle);

      const selectAll = selectAllOnEdit;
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
    box.background(accent(0.06)).focusWithin(new Style().focusRing("none"));
    if (parts.length === 0 && placeholder) {
      const hint = new Text(placeholder).style("inline").nowrap().padX(4).foreground(fg(0.45));
      scroll.child(hint);
      partWidgets.push(hint);
    }
    parts.forEach((crumb, index) => {
      if (index < pinnedCount) return;
      if (index > 0 && !crumb.joined) {
        const separator = separatorText();
        scroll.child(separator);
        partWidgets.push(separator);
      }
      const button = crumbButton(crumb, index === parts.length - 1);
      scroll.child(button);
      partWidgets.push(button);
    });
    // The empty space after the crumbs: pressing it starts typing.
    const rest = new Box()
      .grow()
      .minW(8)
      .alignSelf("stretch")
      .cursor("text")
      // As the toggle does: the press must not move focus itself, or it
      // blurs the field it just opened (measured: entered, focused, then
      // blurred 3 ms later).
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => enterEdit(true));
    scroll.child(rest);
    partWidgets.push(rest);

    const toggle = makeEditToggle();
    box.child(toggle);
    partWidgets.push(toggle);
    scrollToEnd();
  }

  render();
  box.onResize((event) => {
    if (event.id === box.id && !editMode) scrollToEnd();
  });

  root.own(() => {
    leaveEdit();
    scrollWidget = null;
  });

  return {
    setValue(next) {
      if (next === current) return;
      current = next;
      if (!editMode) render();
    },
    isEditing: () => editMode,
    edit() {
      if (editMode) fieldWidget?.selectAll();
      else enterEdit(true);
    },
    commit() {
      if (!editMode) return false;
      void commitInput();
      return true;
    },
  };
}
