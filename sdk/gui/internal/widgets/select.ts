// Retained Select widget (#950; toolkit consolidation PR 5 folded ComboBox
// in). Two ways to fill it: entries (values with labels, and headers) for a
// TypeScript caller, whose popup is a menu; or rows by key, like ListView's
// (`rowKeys`, `onRowNeeded`), whose popup is a ListView — the list engine —
// and whose closed face is the picked key's row. In Wren `items(source)`
// fills it from any items, as it fills a ListView.

import { Style } from "../style.ts";
import type { MenuHandle, MenuItem } from "../menu-engine.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import type { Bounds } from "../floating-layer.ts";
import { Box } from "./box.ts";
import { menuFrame } from "../menu-frame.ts";
import { Icon } from "./icon.ts";
import { ListView } from "./list-view.ts";
import { defaultRowLabel } from "./list-view-row.ts";
import { openPopover, type Popover } from "./popover.ts";
import { checkRowPlace, keyPlaces, type RepeaterKey, type RepeaterRowRequest } from "./repeater.ts";
import { makeRepeaterRow, type RepeaterRow } from "./repeater-row.ts";
import { Text } from "./text.ts";
import { isSelectOption, type SelectEntry } from "./select-types.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Widget, accentColor, foregroundColor, type DesignRows } from "./widget.ts";
import { SELECT_DEFAULTS } from "../../../platform/renderer/widget-defaults.ts";
import { requiredValue } from "../invariant.ts";
import { Listeners, uncaptured } from "../listeners.ts";

/**
 * A drop-down list: the user picks one of its items. In Wren it is filled
 * from any items with `items(source)`, as a ListView is: each row shows the
 * item's text (or is the row a block makes), the picked item is
 * `selectedItem`, and the closed list shows the picked item's row. A
 * TypeScript caller may give it entries instead (`entries`: values with
 * labels, and headers), whose pick is `value`.
 *
 * @example
 * ```wren
 * import "gui/lists" for Select
 * var size = Select.new().items(["Small", "Medium", "Large"])
 * size.selectedItem = "Large"
 * System.print(size.selectedItem) //> Large
 * System.print(size.selectedIndex) //> 2
 * var unit = Select.new([{"value": "mm", "label": "Millimetres"}, {"value": "in", "label": "Inches"}])
 * System.print(unit.value) //> mm
 * ```
 *
 * @example
 * ```ts
 * import { Select } from "../../sdk/gui/toolkit.ts";
 * const unit = new Select([
 *   { value: "mm", label: "Millimetres" },
 *   { value: "in", label: "Inches" },
 * ]).onChange((value) => console.log(value));
 * ```
 *
 * @wren-control icon=chevron-down size=120x26 min=40x20 event=Change order=90
 * @wren-category Lists
 * @wren-container
 * @wren-placed minW=0
 */
export class Select extends Widget {
  readonly #entries = signal<readonly SelectEntry[]>([]);
  readonly #value = signal("");
  readonly #open = signal(false);
  readonly #changeHandlers = new Listeners<(value: string) => void>();
  readonly #pickHandlers = new Listeners<(value: string) => void>();
  readonly #label: Text;
  readonly #caret: Icon;
  #handle: MenuHandle | null = null;
  #disabled = false;
  #popupStyle: "select" | "context" = "select";
  #request = 0;
  // ── Rows by key (null: filled by entries) ───────────────────────────────
  #keys: readonly RepeaterKey[] | null = null;
  #keyIndex = new Map<RepeaterKey, number>();
  /** The picked key, or a pick waiting for its key (as a list's). */
  readonly #picked = signal<RepeaterKey | null>(null);
  readonly #rowNeeded = new Listeners<(request: RepeaterRowRequest) => void>();
  readonly #rowReleased = new Listeners<(request: RepeaterRowRequest) => void>();
  readonly #selectionChange = new Listeners<(selectedIndex: number | null) => void>();
  /** The closed face of rows by key: the picked key's row sits in it. */
  #faceHost: Box | null = null;
  #face: { key: RepeaterKey; row: RepeaterRow | null; widget: WidgetNode } | null = null;
  /** The open popup of rows by key. */
  #popover: Popover | null = null;
  #list: ListView | null = null;
  #rowSize = 24;

  /** Makes a drop-down list of entries. */
  constructor(entries: readonly SelectEntry[] = []) {
    super("box", "select");
    // Basis auto, not grow()'s 0: a Select that hugs its content sizes from
    // the label's text. A browser measures the text even at basis 0, but
    // Yoga (the Skia renderer's layout) sizes the row from the basis and
    // gave the label no width at all.
    this.#label = new Text().style("inline").growAuto().minW(0).nowrap().ellipsis().noPointer();
    this.#caret = new Icon("chevron-down-2").w(14).h(14).flexNone().noPointer().opacity(0.55);
    this.semantics({ role: "button", focusable: true, tabIndex: 0, expanded: false })
      .bindSelected(this.#open)
      .paintState("selected", new Style().outline(accentColor(0.6), 1, -1))
      .onClick((event) => {
        this.#toggle(event.bounds);
      })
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
      .onChangeEvent((event) => {
        this.#pick(event.value);
        for (const handler of this.#pickHandlers.values()) handler(event.value);
      });
    this.children([this.#label, this.#caret]);
    // A Select is a `box`, so the kernel's pointer-owning kinds
    // (`pointer-ownership.ts`) do not cover it: its press opens the list and
    // must never start a drag of the window or row around it.
    this.flexRow().minW(0).padR(3).noDrag();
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
    this.entries(entries);
    this.own(() => {
      this.#close();
      this.#releaseFace();
      // The face it is not showing now is not a child, so it goes here.
      for (const face of [this.#label, this.#faceHost])
        if (face && face.lifecycle !== "disposed") face.dispose();
    });
  }

  /** Open 11px disclosure chevron used by low-emphasis form selectors. */
  subtleCaret(): this {
    this.#caret.w(11).h(11).foreground(foregroundColor(0.55)).opacity(1).name("chevron-down");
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

  /** Which presentation the open list uses ("select" where none was set). */
  getPopupStyle(): "select" | "context" {
    return this.#popupStyle;
  }

  // ── Entries ──────────────────────────────────────────────────────────────

  /** Sets the entries the list offers: options (a value and its label) and headers. */
  entries(entries: readonly SelectEntry[]): this {
    untrack(() => {
      this.#useKeys(null);
    });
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

  /** The entries the list offers. */
  getEntries(): readonly SelectEntry[] {
    return this.#entries.get();
  }

  /** Follows a signal with the entries the list offers. */
  bindEntries(entries: ReadSignal<readonly SelectEntry[]>): this {
    return this.own(effect(() => this.entries(entries.get())));
  }

  /** Picks the entry with this value. */
  value(value: string): this {
    this.#value.set(value);
    this.control({ value });
    return this;
  }

  /** Follows a signal with the picked entry. */
  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * The user picked an item: an entry's value, or (rows by key) the picked
   * key's text.
   *
   * @wren-design
   */
  onChange(handler: (value: string) => void): this {
    this.#changeHandlers.add(handler);
    return this;
  }

  /**
   * The user chose an item from the open list, even the one already shown
   * (after `onChange` when it changed): for a choice that means "do it"
   * again, such as installing what the list names.
   */
  onPick(handler: (value: string) => void): this {
    this.#pickHandlers.add(handler);
    return this;
  }

  /** The picked entry's value. */
  getValue(): string {
    return this.#value.get();
  }

  // ── Rows by key ──────────────────────────────────────────────────────────

  /**
   * Fills the list with one row per key, as a ListView's rows on request:
   * the program fills each row it is asked for (`onRowNeeded`), the closed
   * list shows the picked key's row, and the pick follows its key and
   * clears when the key leaves. Each key appears once. A list bound to
   * Items (`items(source)`) owns its keys: keys given here (or entries)
   * replace them until the items next change, when the list sends its own
   * again.
   *
   * @example
   * ```wren
   * import "gui/lists" for Select
   * import "gui/toolkit" for Text
   * var size = Select.new()
   * size.onRowNeeded {|e| e.row.child(Text.new("Size %(e.key)")) }
   * size.rowKeys = ["s", "m", "l"]
   * System.print(size.rowKeys.count) //> 3
   * ```
   */
  rowKeys(keys: readonly RepeaterKey[]): this {
    // A change, not a read: a caller filling the list inside its own effect
    // must not come to depend on it.
    untrack(() => {
      this.#useKeys([...keys]);
    });
    return this;
  }

  /**
   * Changes the keys in one place: the `removed` keys from `at` go and
   * `keys` take their place, as `rowKeys` with the whole list would. The
   * list must have keys already (`rowKeys`), and `expected` is how many
   * the caller last gave it: a list whose keys someone else changed since
   * (another `rowKeys`, or entries) refuses the splice rather than
   * splicing keys it does not hold. A list bound to Items (`items(source)`)
   * owns its keys and splices them itself.
   *
   * @example
   * ```wren
   * import "gui/lists" for Select
   * var size = Select.new()
   * size.rowKeys = ["s", "l"]
   * size.spliceRowKeys(1, 0, ["m"], 2)
   * System.print(size.rowKeys) //> [s, m, l]
   * ```
   */
  spliceRowKeys(at: number, removed: number, keys: readonly RepeaterKey[], expected: number): this {
    const old = this.#keys;
    if (!old)
      throw new Error("Select.spliceRowKeys: the list has no keys yet (give them with rowKeys).");
    if (expected !== old.length)
      throw new Error(
        `Select.spliceRowKeys: the caller expected ${String(expected)} rows, but the list has ${String(old.length)} (its keys were changed since; give them whole with rowKeys).`,
      );
    if (
      !Number.isInteger(at) ||
      !Number.isInteger(removed) ||
      at < 0 ||
      removed < 0 ||
      at + removed > old.length
    )
      throw new RangeError(
        `Select.spliceRowKeys: no ${String(removed)} keys at ${String(at)} (the list has ${String(old.length)}).`,
      );
    return this.rowKeys([...old.slice(0, at), ...keys, ...old.slice(at + removed)]);
  }

  /** The key of each row, in order (none while it is filled by entries). */
  getRowKeys(): readonly RepeaterKey[] {
    return this.#keys ? [...this.#keys] : [];
  }

  /** How many rows it has. */
  getRowCount(): number {
    return this.#keys?.length ?? 0;
  }

  /**
   * Picks the row with that key (null: none). A key no row has yet waits
   * for it, and a change of keys without it clears it silently. A pick made
   * in code is not reported.
   */
  selectedKey(key: RepeaterKey | null): this {
    untrack(() => {
      this.#picked.set(key);
      this.#refreshFace();
      this.#list?.selectedKey(key);
    });
    return this;
  }

  /** The key of the picked row (or of a pick waiting for its row), or null. */
  getSelectedKey(): RepeaterKey | null {
    return this.#picked.get();
  }

  /**
   * Picks the row at that index (null: none). A pick made in code is not
   * reported. A place the list does not have (past its rows, or any place
   * before it has rows) is refused with an error; a pick made before its
   * row arrives is `selectedKey`'s.
   */
  selectedIndex(index: number | null): this {
    const keys = this.#keys ?? [];
    checkRowPlace(index, keys.length, "Select");
    return this.selectedKey(
      index === null ? null : requiredValue(keys[index], "required keys[index]"),
    );
  }

  /** The index of the picked row, or null. */
  getSelectedIndex(): number | null {
    const key = this.#picked.get();
    if (key === null) return null;
    return this.#keyIndex.get(key) ?? null;
  }

  /**
   * The height of a row of the open list not yet shown, in pixels: a long
   * list shows only the rows near the view, and measures those. 24 by
   * default.
   */
  estimatedRowSize(size: number): this {
    this.#rowSize = Math.max(1, size);
    this.#list?.estimatedRowSize(this.#rowSize);
    return this;
  }

  /** The height of a row of the open list not yet shown. */
  getEstimatedRowSize(): number {
    return this.#rowSize;
  }

  /** The rows the open list shows now (none while it is closed). */
  getRowWidgets(): readonly WidgetNode[] {
    return this.#list?.getRowWidgets() ?? [];
  }

  /**
   * A row is needed: the closed list's face for the picked key, or a row
   * of the open list. Put its content in `e.row`; the row is the program's
   * until `onRowReleased` gives it back.
   *
   * @wren-template default=defaultRow
   */
  onRowNeeded(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowNeeded.add(handler);
    // The face shows the program's row from now on.
    uncaptured(() => {
      untrack(() => {
        this.#refreshFace(true);
      });
    });
    return this;
  }

  /** A row the program filled is no longer shown: the program disposes it. */
  onRowReleased(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowReleased.add(handler);
    return this;
  }

  /** The user picked a row (or the picked row's key left): its index, or null. */
  onSelectionChange(handler: (selectedIndex: number | null) => void): this {
    this.#selectionChange.add(handler);
    return this;
  }

  /**
   * The row a list shows for an item when it is given no row of its own:
   * the item's text, as a ListView's default row draws a label.
   *
   * @example
   * ```wren
   * import "gui/lists" for Select
   * System.print(Select.new().defaultRow("Ada").text) //> Ada
   * ```
   */
  defaultRow(label: string): Widget {
    return defaultRowLabel(label);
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

  /** Switches to rows by key (`keys`) or back to entries (null). */
  #useKeys(keys: RepeaterKey[] | null): void {
    if (keys === null) {
      if (this.#keys === null) return;
      this.#close();
      this.#releaseFace();
      this.#keys = null;
      this.#keyIndex = new Map();
      this.#picked.set(null);
      this.replaceChildren([this.#label, this.#caret]);
      return;
    }
    // Checked before anything changes: a key given twice is the caller's bug.
    const index = keyPlaces(keys, "Select");
    const before = this.#keys === null ? null : this.#keyIndex;
    if (before === null) {
      this.#close();
      // Rows by key replace the entries.
      this.#entries.set([]);
      this.#faceHost ??= new Box().flexRow().growAuto().minW(0).clip().noPointer();
      this.replaceChildren([this.#faceHost, this.#caret]);
    }
    this.#keys = keys;
    this.#keyIndex = index;
    const picked = this.#picked.get();
    if (picked !== null && !index.has(picked)) {
      // A pick waiting for its key leaves without a report: it was no row.
      const shown = before?.has(picked) ?? false;
      this.#picked.set(null);
      if (shown) this.#fireSelectionChange();
    }
    this.#refreshFace();
    this.#list?.rowKeys(keys);
  }

  /** Shows the picked key's row in the closed face (nothing when no row
   *  has it); `rebuild` asks for it again even when the key is the same. */
  #refreshFace(rebuild = false): void {
    if (this.#keys === null || !this.#faceHost) return;
    const picked = this.#picked.get();
    const key = picked !== null && this.#keyIndex.has(picked) ? picked : null;
    if (!rebuild && (this.#face?.key ?? null) === key) return;
    this.#releaseFace();
    if (key === null) return;
    const index = requiredValue(this.#keyIndex.get(key), "required this.#keyIndex.get(key)");
    this.#faceInset(this.#rowNeeded.size > 0);
    if (this.#rowNeeded.size) {
      // The face cancels the Select's padding and the row puts it back: a
      // default row's text sits where an entry's label does, and a program
      // that lays its row from the edge, as the open list's are, zeroes it
      // (Wrench's templates).
      const pad = SELECT_DEFAULTS.layout.padding;
      const row = makeRepeaterRow()
        .flexRow()
        .growAuto()
        .minW(0)
        .padL(pad.left)
        .padT(pad.top)
        .padB(pad.bottom);
      this.#face = { key, row, widget: row };
      this.#faceHost.child(row);
      const request = { index, key, row };
      for (const fn of this.#rowNeeded.values()) fn(request);
    } else {
      // Rows given by key alone show their key, as a ListView's do.
      const widget = defaultRowLabel(String(key));
      this.#face = { key, row: null, widget };
      this.#faceHost.child(widget);
    }
  }

  /** A program's row is laid from the Select's own edge, as the open
   *  list's rows are, so a row reads the same closed and open (and in a
   *  designer, which places the template on the Select's box); the row
   *  carries the padding back unless its program zeroes it. The key's text
   *  sits at the Select's padding, like an entry's label. */
  #faceInset(fromEdge: boolean): void {
    const pad = SELECT_DEFAULTS.layout.padding;
    this.#faceHost
      ?.mL(fromEdge ? -pad.left : 0)
      .mT(fromEdge ? -pad.top : 0)
      .mB(fromEdge ? -pad.bottom : 0);
  }

  /** A designer's sketch: the first of the default rows picked, or for a
   *  template an empty face laid from the Select's edge (the designer draws
   *  the template's controls over it; its rows, sized for a list, are not
   *  the closed face's); the caret stays either way. */
  protected override designRowsChanged(rows: DesignRows | null): void {
    if (rows?.kind === "default") {
      this.rowKeys(rows.labels).selectedKey(rows.labels[0] ?? null);
      return;
    }
    untrack(() => {
      this.#useKeys(null);
    });
    this.#faceHost?.replaceChildren([]);
    if (rows?.kind !== "template") {
      this.replaceChildren([this.#label, this.#caret]);
      return;
    }
    this.#faceHost ??= new Box().flexRow().growAuto().minW(0).clip().noPointer();
    this.#faceInset(true);
    this.replaceChildren([this.#faceHost, this.#caret]);
  }

  /** Gives the face's row back to the program (or drops the key's text). */
  #releaseFace(): void {
    const face = this.#face;
    if (!face) return;
    this.#face = null;
    if (face.row && this.#rowReleased.size) {
      const index = this.#keyIndex.get(face.key) ?? 0;
      const request = { index, key: face.key, row: face.row };
      for (const fn of this.#rowReleased.values()) fn(request);
      // The program disposes it; it leaves the face now.
      if (face.row.parent && face.row.lifecycle !== "disposed") this.#faceHost?.remove(face.row);
      return;
    }
    if (face.widget.lifecycle !== "disposed") face.widget.dispose();
  }

  #fireSelectionChange(): void {
    untrack(() => {
      const index = this.getSelectedIndex();
      for (const fn of this.#selectionChange.values()) fn(index);
    });
  }

  #close(): void {
    this.#request += 1;
    const handle = this.#handle;
    const popover = this.#popover;
    this.#handle = null;
    this.#popover = null;
    this.#list = null;
    this.#open.set(false);
    this.semantics({ expanded: false });
    handle?.close();
    popover?.close();
  }

  #toggle(bounds: Bounds): void {
    if (this.#open.get()) {
      this.#close();
      return;
    }
    if (this.#disabled) return;
    if (this.#keys !== null) {
      this.#openList(bounds);
      return;
    }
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
              muted: entry.muted,
              current:
                this.#popupStyle === "select" ? entry.value === this.#value.get() : undefined,
              action: () => {
                this.#pick(entry.value);
                for (const handler of this.#pickHandlers.values()) handler(entry.value);
              },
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

  /** Opens the rows by key: a ListView (the list engine) hung under the
   *  face in the menu band, its rows the program's, the pick highlighted. */
  #openList(bounds: Bounds): void {
    const keys = this.#keys;
    if (!keys?.length) return;
    const environment = this.requireEnvironment();
    const request = ++this.#request;
    // The rows this list handed the program, until they go back.
    const handed = new Map<WidgetNode, RepeaterKey>();
    const list = new ListView()
      .noBorder()
      .maxH(320)
      .scrollY()
      .thinScrollbar()
      .estimatedRowSize(this.#rowSize);
    if (this.#rowNeeded.size)
      list.onRowNeeded(({ index, key, row }) => {
        handed.set(row, key);
        const asked = { index, key, row };
        for (const fn of this.#rowNeeded.values()) fn(asked);
      });
    const giveBack = (index: number, key: RepeaterKey, row: RepeaterRow) => {
      if (handed.delete(row) && this.#rowReleased.size) {
        const back = { index, key, row };
        for (const fn of this.#rowReleased.values()) fn(back);
        return;
      }
      if (row.lifecycle !== "disposed") row.dispose();
    };
    list.onRowReleased(({ index, key, row }) => {
      giveBack(index, key, row);
    });
    // The list goes with its popover, its rows before it: the rows the
    // program still holds go back to it then (it ends what it built).
    list.own(() => {
      for (const [row, key] of handed)
        giveBack(this.#keyIndex.get(key) ?? 0, key, row as RepeaterRow);
    });
    list.rowKeys(keys).selectedKey(this.#picked.get());
    // A click on a row picks it, the one already picked included (the list
    // reports only a change of its own pick). The press names the list (its
    // press target); the pointer going down names the row under it.
    let onRow = false;
    list.onPointer((event) => {
      if (event.phase === "down" && event.primary)
        onRow = list.getRowWidgets().some((row) => contains(row, event.id));
    });
    list.onClick(() => {
      if (!onRow) return;
      onRow = false;
      const key = list.getSelectedKey();
      if (key !== null) this.#choose(key);
    });
    const offKeys = environment.services.keyboard.push("select", (e) => {
      if (e.kind !== "down" || e.composing) return false;
      switch (e.key) {
        case "Enter":
        case " ": {
          const key = list.getSelectedKey();
          if (key !== null) this.#choose(key);
          else this.#close();
          return true;
        }
        case "Tab":
          this.#close();
          return false;
        default:
          // Navigation and typing are the list engine's: it moves its
          // highlight as its own keys would, without reporting a pick.
          return list.moveByKey(e);
      }
    });
    const frame = menuFrame().child(list);
    this.#open.set(true);
    this.semantics({ expanded: true });
    this.#list = list;
    this.#popover = openPopover(
      {
        anchor: bounds,
        content: frame,
        matchWidth: true,
        band: "menu",
        placement: "bottom-start",
        trigger: this,
      },
      environment,
    );
    this.#popover.onDismiss(() => {
      offKeys();
      if (request !== this.#request) return;
      this.#popover = null;
      this.#list = null;
      this.#open.set(false);
      this.semantics({ expanded: false });
    });
  }

  /** The user picked the row with that key in the open list. */
  #choose(key: RepeaterKey): void {
    this.#close();
    this.focus();
    if (key !== this.#picked.get()) {
      this.#picked.set(key);
      this.#refreshFace();
      this.#fireSelectionChange();
      for (const handler of this.#changeHandlers.values()) handler(String(key));
    }
    for (const handler of this.#pickHandlers.values()) handler(String(key));
  }

  #pick(value: string): void {
    if (value === this.#value.get()) return;
    this.#value.set(value);
    this.control({ value });
    for (const handler of this.#changeHandlers.values()) handler(value);
  }
}

/** Whether the widget with that id is `node` or inside it. */
function contains(node: WidgetNode, id: number): boolean {
  if (node.id === id) return true;
  return node.childNodes.some((child) => contains(child, id));
}
