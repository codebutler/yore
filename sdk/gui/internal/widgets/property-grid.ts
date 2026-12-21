// Retained PropertyGrid widget (Wrench roadmap I8) — the classic property grid.
//
// A dense two-column name/value inspector over a typed spec: the caller hands
// in a reactive list of SECTIONS (a category and its property rows) and a
// reactive record of VALUES, and gets back immutable `{ key, value, phase }`
// edits. No getters/setters cross the boundary — a row is described, never
// wired, so the same description drives an undo step, a script verb, or a
// generated object model.
//
// The look is the Visual Studio / VB6 Properties window translated into the
// desktop's tokens, and it is the widget's DEFAULT — no consumer styles a row:
//   - 20px rows with 1px gridlines, a narrow shaded gutter on the left, and a
//     name column the user resizes by dragging its divider (persisted per
//     `persistKey`);
//   - the selected row's NAME cell filled with the accent, its value untouched;
//   - values that differ from their defaults (`bindDefaults`) in bold,
//     read-only values dimmed, colours as a swatch plus their hex;
//   - a labelled section becomes a full-width shaded CATEGORY row with an
//     expand/collapse chevron and its `tools` on the right;
//   - a description pane under a splitter — the selected property's name in
//     bold and its `description` — whenever any row carries one.
// Every value cell IS its editor, borderless in the cell: a text field, a
// number field, a dropdown (enum, and True/False for booleans), a colour
// swatch that opens `ColorPicker`, and the "…" popovers for font and list
// rows. The grid is one Tab stop: Up/Down/Home/End/PageUp/PageDown move the
// selected row, Enter/F2/Tab go into its value, typing starts a text edit,
// Escape in an editor cancels it and comes back to the grid.
//
// The two signals are deliberately separate. Structure rebuilds only when the
// SECTIONS change; a values-only push updates each editor in place through its
// own effect, so a live drag (or Wrench's type-to-edit) never rebuilds the row
// it is editing. Keep it that way: never read the values signal while building
// a section.
//
// Ownership: the grid OWNS every widget a section hands it (`tools`, `content`)
// and disposes them when the sections list is replaced. Build them fresh per
// push — do not pass a long-lived host.
//
// Kinds: `number`, `enum`, `color`, `text`, `multiline`, `boolean`,
// `readonly`, `font`, `list`, `path`. The union is additive. A value is always
// a scalar: a font row's value is `formatPropertyFont`'s string (all five
// facts in ONE edit, so one undo step), a list row's is its items one per
// line, and a path row's is the path text.
//
// The colour row is a `ColorPicker` (roadmap I9) and, with the text-shaped
// editors, one of the editors that can ABANDON a gesture, which is where
// `phase: "cancel"` comes from: a caller that applied previews puts them back,
// and records no undo step for a choice the user never made.

import { requiredValue } from "../invariant.ts";
import { Style } from "../style.ts";
import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { widgetStateIn } from "../host-services.ts";
import {
  computed,
  effect,
  signal,
  untrack,
  type ReadSignal,
  type Signal,
} from "../../../std/signal.ts";
import {
  describePropertyFont,
  describePropertyList,
  formatPropertyFont,
  parsePropertyFont,
  type PropertyFont,
} from "../../property-font.ts";
import { Button } from "./button.ts";
import { EmptyNote } from "./empty-note.ts";
import { Box } from "./box.ts";
import { Checkbox } from "./checkbox.ts";
import { ColorPicker } from "./color-picker.ts";
import { Color } from "../../../std/color.ts";
import { Insets } from "../../../std/insets.ts";
import { FormRow } from "./form-row.ts";
import { BorrowedContentBox } from "./borrowed-content-box.ts";
import { Icon } from "./icon.ts";
import type { Bounds } from "../floating-layer.ts";
import { Input } from "./input.ts";
import { ListView } from "./list-view.ts";
import { Text } from "./text.ts";
import { Select } from "./select.ts";
import type { SelectOption } from "./select-types.ts";
import { SplitView } from "./split-view.ts";
import { TextArea } from "./text-area.ts";
import type { TextControl } from "./text-control.ts";
import {
  type DragSample,
  Widget,
  accentColor,
  buttonColor,
  foregroundColor,
  inputColor,
  transparentColor,
  windowColor,
} from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { describeDockLayout } from "../dock-layout-model.ts";
import { itemAt } from "../../../std/array.ts";
import { HandlerSlot } from "../listeners.ts";

/** What a property row reads and writes. */
export type PropertyValue = string | number | boolean;

/** Values by spec key. A key the record omits renders as empty. */
export type PropertyValues = Readonly<Record<string, PropertyValue>>;

interface PropertySpecBase {
  /** The key of the row's value (in `values`, and in its edits). */
  readonly key: string;
  /** The name the row shows. */
  readonly label: string;
  /** Shown in the grid's description pane while the row is selected. */
  readonly description?: string;
  /** Spoken row name when the visual label needs surrounding context. */
  readonly ariaLabel?: string;
  /** An opt-in value shown as a child of another property row. */
  readonly indent?: boolean;
  /** Shows a link button on the selected or hovered row (filled while the
   *  row is bound): one press asks the host to edit the row's formula, the
   *  same request as `editFormula(key)`. Needs `onEditFormula`. */
  readonly bindable?: boolean;
}

/** A free-text row — a bare field that previews every keystroke. */
export interface TextPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "text";
}

/** A multi-line text row — one line at rest, growing while it is edited. */
export interface MultilinePropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "multiline";
}

/** An on/off row — a True/False dropdown that commits on every pick. */
export interface BooleanPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "boolean";
}

/** A value the user can read but not edit. */
export interface ReadonlyPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "readonly";
}

/** A row only a formula fills (a Repeater's Items, F16 § 6): no value
 *  editor — at rest it shows a dim `=` hint, and a click, Enter, F2 or `=`
 *  asks the host for the formula (`onEditFormula`). While bound it shows
 *  the binding like any row. */
export interface FormulaPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "formula";
  /** The formula may be two-way (`↔`): the control writes it back. */
  readonly linkable?: boolean;
}

/** A numeric row — a number field honouring the spec's bounds. */
export interface NumberPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "number";
  /** The smallest value the field takes. */
  readonly min?: number;
  /** The largest value the field takes. */
  readonly max?: number;
  /** The field's step (its arrow keys). */
  readonly step?: number;
}

/** A closed choice — a dropdown over the options. */
export interface EnumPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "enum";
  /** The choices on offer. */
  readonly options: readonly PropertyOption[];
}

/** A color row — a swatch the user opens to pick a `Color`, carried as its
 *  text form (`accent`, `#336699`, `#336699/#88aadd`). With `unset`,
 *  the row also offers that label as a way to clear the value: it commits the
 *  empty string, and an empty (or missing) value shows the label. Wrench's
 *  "theme" colours ride on it — `""` means "follow the theme tokens". */
export interface ColorPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "color";
  /** A label for "no colour" (clearing commits ""), e.g. "Theme". */
  readonly unset?: string;
}

/** A font row — a summary plus a "…" button opening a family/size/style
 *  editor. The value is `formatPropertyFont`'s string; `families` lists the
 *  faces on offer (value = what the caller stores, label = what it shows). */
export interface FontPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "font";
  /** The faces on offer: the value stored, and the name shown. */
  readonly families: readonly SelectOption[];
  /** The smallest size the editor takes. */
  readonly minSize?: number;
  /** The largest size the editor takes. */
  readonly maxSize?: number;
}

/** Space on four sides (a padding or margin) — Figma's insets field: a
 *  summary plus a "…" button opening Top, Right, Bottom and Left fields
 *  with a "Same on every side" switch. The value is the CSS-style text
 *  `Insets.toString()` writes ("12 14"). */
export interface InsetsPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "insets";
}

/** A named glyph chosen from the host's available icon names. */
export interface IconPropertySpec extends PropertySpecBase {
  readonly kind: "icon";
  /** The icons the row offers, by name. */
  readonly icons: readonly string[];
}

/** A list of strings — an item count plus a "…" button opening a text area
 *  with one item per line. The value is the items joined with `\n`. */
export interface ListPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "list";
}

/** A file path — a text field plus, when the grid has a picker
 *  (`pickPath`), a "…" button that asks it for one. */
export interface PathPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "path";
}

/** A DockLayout's arrangement, as `serialize` writes it — a summary
 *  ("2 docked, 1 auto-hidden") plus a "…" button that asks the host to
 *  edit it graphically (`onEditValue`). Without a handler it is a
 *  multi-line text row. */
export interface DockLayoutPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "dockLayout";
}

/** A length with a sizing mode beside it — Figma's W/H field: the number
 *  (this row's key) and a compact Fixed / Hug / Fill dropdown that edits
 *  ANOTHER key (`modeKey`), each change its own edit. The number is only
 *  editable while the mode is `fixedMode`; otherwise it shows the size the
 *  mode produced, dimmed. */
export interface SizePropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "size";
  /** The key the mode dropdown edits. */
  readonly modeKey: string;
  /** The sizing modes on offer (Fixed, Hug, Fill). */
  readonly modes: readonly SelectOption[];
  /** The mode in which the number is editable. */
  readonly fixedMode: string;
  /** The smallest length the field takes. */
  readonly min?: number;
  /** The largest length the field takes. */
  readonly max?: number;
}

/** A closed choice shown as a row of icon buttons (an alignment picker):
 *  one click commits. Each option's icon is its button, its label the
 *  tooltip. */
export interface SegmentedPropertySpec extends PropertySpecBase {
  /** The kind of row: how its value is shown and edited. */
  readonly kind: "segmented";
  /** The choices on offer. */
  readonly options: readonly PropertyOption[];
}

/** One choice of an `enum` or `segmented` row. */
export interface PropertyOption extends SelectOption {
  /** Bare icon name (no `px-` prefix): a segmented row's button shows it
   *  (its label when there is none). An enum row's dropdown shows the
   *  label only. */
  readonly icon?: string;
}

/** One row of a property grid, by `kind`: what it shows and how its value
 *  is edited. */
export type PropertySpec =
  | NumberPropertySpec
  | SizePropertySpec
  | SegmentedPropertySpec
  | EnumPropertySpec
  | ColorPropertySpec
  | TextPropertySpec
  | MultilinePropertySpec
  | BooleanPropertySpec
  | ReadonlyPropertySpec
  | FormulaPropertySpec
  | FontPropertySpec
  | InsetsPropertySpec
  | IconPropertySpec
  | ListPropertySpec
  | PathPropertySpec
  | DockLayoutPropertySpec;

/** One category and the rows under it. `content` is the composition slot for
 *  the affordances a property row cannot express (an align bar, a row of style
 *  chips, a button) — not a styling escape hatch. */
export interface PropertySection {
  /** Stable identity: a collapsed category stays collapsed across pushes. */
  readonly id: string;
  /** Omitted → the rows sit flush, with no category row. */
  readonly label?: string;
  /** Right-hand affordances on the category row (Burst's "+ Add", an
   *  effect's move/remove buttons). */
  readonly tools?: readonly Widget[];
  /** Its rows, in order. */
  readonly specs?: readonly PropertySpec[];
  /** Extra content below the rows, inside the category. */
  readonly content?: readonly Widget[];
}

/** `preview` fires continuously while a value is being dragged or typed;
 *  `commit` fires once when the gesture ends (blur, Enter, a picked option);
 *  `cancel` fires when an editor that can be abandoned was (Escape in a text
 *  field, the colour or "…" popover dismissed) and carries the value the
 *  gesture STARTED with, so a caller that has been applying previews can
 *  restore it. */
export interface PropertyEdit {
  /** The key of the row that was edited. */
  readonly key: string;
  /** The value previewed, committed, or restored on cancel. */
  readonly value: PropertyValue;
  /** How far the gesture got. */
  readonly phase: "preview" | "commit" | "cancel";
}

/** A row driven by a formula (a designer's binding, F16 § 5): the grid shows
 *  it instead of the row's editor — a direction glyph, then `= ` and the
 *  formula's text — and asks the host to edit it. */
export interface PropertyBinding {
  /** The spec key of the row it drives. */
  readonly key: string;
  /** The formula's text, as the user wrote it (no leading `=`). */
  readonly formula: string;
  /** The row writes back to the formula's cell. */
  readonly twoWay?: boolean;
  /** Why the formula's last read failed (one line naming the error), when
   *  the value shown elsewhere is an older one: the row is dimmed and the
   *  reason is its tooltip. */
  readonly stale?: string;
}

/** The grid asking its host to edit a row's formula: a click on a bound
 *  cell, `=` typed on the selected row (`typed`), or Edit Formula…. The
 *  bounds are the row's value cell, to hang a popover from. */
export interface PropertyFormulaRequest {
  /** The row's key: the property whose formula is asked for. */
  readonly key: string;
  /** The value cell's box, where a popover anchors. */
  readonly bounds: Bounds;
  /** A character typed on the selected row that started the edit (`=`), if one did. */
  readonly typed?: string;
  /** Start the host editor in its expression mode. */
  readonly preferCustom?: boolean;
}

/** A `path` row's "…" asking for a file (`onPickPath`). */
export interface PropertyPathRequest {
  /** The row's key: answer with `pathPicked(key, path)`. */
  readonly key: string;
  /** The row's current value, where a picker may start. */
  readonly current: string;
}

/** A row the host edits in a window of its own (a `dockLayout` row's "…",
 *  `onEditValue`). */
export interface PropertyValueRequest {
  /** The row's key: answer with `valueEdited(key, value)`. */
  readonly key: string;
  /** The row's current value, where the editor starts. */
  readonly current: string;
}

export interface PropertyGridOptions {
  /** Persists the name column's width (`yore-splitter.<key>.columns`) and the
   *  description pane's height (`yore-splitter.<key>.description`). */
  readonly persistKey?: string;
}

const ROW_HEIGHT = 20;
const GUTTER = 12;
const NAME_WIDTH = 110;
const NAME_MIN = 40;
const VALUE_MIN = 48;
const SWATCH_WIDTH = 20;
const SWATCH_HEIGHT = 12;
const NUMBER_WIDTH = 64;
/** The size row's Fixed/Hug/Fill dropdown. */
const MODE_WIDTH = 58;
const SELECT_MIN_WIDTH = 92;
const BOOLEAN_OPTIONS: readonly SelectOption[] = [
  { value: "true", label: "True" },
  { value: "false", label: "False" },
];

/** The gutter and category shading — a wash over the grid's field colour, so
 *  it flips with the theme. */
const shade = () => foregroundColor(0.07);
const gridline = () => foregroundColor(0.12);

interface RowEntry {
  readonly key: string;
  readonly section: string;
  row: Box | null;
  readonly spec: PropertySpec;
}

interface VirtualPropertyEntry {
  readonly id: string;
  readonly section: PropertySection;
  readonly entry?: RowEntry;
  readonly content?: Widget;
}

/**
 * The classic property grid: named rows of values, grouped in categories,
 * each value cell its own editor. Give it `sections` (the rows) and `values`
 * (by key); it reports every change as an `onEdit` of `{ key, value, phase }`.
 *
 * @wren-control icon=proportions size=220x260 min=120x80 event=Edit
 * @wren-category Lists
 */
export class PropertyGrid extends Widget {
  readonly #sections: Signal<readonly PropertySection[]> = signal<readonly PropertySection[]>([]);
  readonly #values: Signal<PropertyValues> = signal<PropertyValues>({});
  readonly #defaults: Signal<PropertyValues | null> = signal<PropertyValues | null>(null);
  readonly #bound: Signal<ReadonlyMap<string, PropertyBinding>> = signal<
    ReadonlyMap<string, PropertyBinding>
  >(new Map());
  readonly #onEditFormula = new HandlerSlot<(request: PropertyFormulaRequest) => void>();
  readonly #onRowContext = new HandlerSlot<(key: string, x: number, y: number) => void>();
  readonly #mixed: Signal<ReadonlySet<string>> = signal<ReadonlySet<string>>(new Set());
  readonly #collapsed: Signal<ReadonlySet<string>> = signal<ReadonlySet<string>>(new Set());
  readonly #selected: Signal<string | null> = signal<string | null>(null);
  /** Focus is somewhere in the grid (its body or a value editor). */
  readonly #focused: Signal<boolean> = signal(false);
  readonly #nameWidth: Signal<number>;
  readonly #rowList: Signal<readonly RowEntry[]> = signal<readonly RowEntry[]>([]);
  readonly #persistKey: string | undefined;
  /** The scrolling, focusable body — the grid's one Tab stop. */
  readonly #body: Box;
  readonly #rows: Box;
  /** Each row's value cell, to hang a formula popover from. */
  readonly #cells = new Map<string, Box>();
  /** "No properties" while no section has a row. */
  readonly #emptyNote = new EmptyNote(
    () => this.#sections.get().every((s) => !s.specs?.length && !s.content?.length),
    (note) => this.#body.relative().child(note),
  );
  readonly #built: Widget[] = [];
  readonly #borrowed = new Set<Widget>();
  #virtualList: ListView<string> | null = null;
  #virtualEntries: VirtualPropertyEntry[] = [];
  #visibleVirtual: VirtualPropertyEntry[] = [];
  /** Row editors by key, for focusRow — rebuilt with the sections. */
  readonly #editors = new Map<string, Widget>();
  readonly #onSelect = new HandlerSlot<(key: string | null) => void>();
  readonly #onEdit = new HandlerSlot<(edit: PropertyEdit) => void>();
  readonly #onPickPath = new HandlerSlot<(request: PropertyPathRequest) => void>();
  readonly #onEditValue = new HandlerSlot<(request: PropertyValueRequest) => void>();
  /** The row currently taking keystrokes. Its values echo must not replace them. */
  #draftKey: string | null = null;

  /** An empty grid. `persistKey` stores the name column's width and the
   *  description pane's height under that key. */
  constructor(opts: PropertyGridOptions = {}) {
    super("box");
    this.#persistKey = opts.persistKey;
    this.#nameWidth = signal(NAME_WIDTH);
    // The stored width belongs to where the grid is shown.
    const persistKey = this.#persistKey;
    if (persistKey)
      this.whenHostServices((services) => {
        const raw = widgetStateIn(services, "PropertyGrid")?.read(
          `yore-splitter.${persistKey}.columns`,
        );
        const stored = Number.parseFloat(raw ?? "");
        if (Number.isFinite(stored)) this.#nameWidth.set(Math.max(NAME_MIN, stored));
      });

    this.#rows = new Box().flexCol().relative().minW(0).background(inputColor()).noSelect();
    this.#body = widgetKernel(
      widgetKernel(
        new Box()
          .flexCol()
          .grow()
          .minH(0)
          .minW(0)
          .scrollY()
          .thinScrollbar()
          .background(inputColor()),
      )
        .semantics({ role: "grid", focusable: true, label: "Properties" })
        .focusStop()
        // No ring: the selected row's name cell is the focus indicator — solid
        // accent while the grid has focus, a quiet wash when it does not.
        .noOutline()
        .onFocusChange((focused) => {
          this.#focused.set(focused);
        }),
    )
      .onKeyEvent((event) => this.#onKey(event))
      .child(this.#rows);

    const description = this.#descriptionPane();
    const hasDescriptions = computed(() =>
      this.#sections.get().some((s) => s.specs?.some((spec) => spec.description !== undefined)),
    );
    const split = new SplitView(this.#body, description, {
      axis: "y",
      mode: "px",
      fixedPane: "b",
      defaultPx: 64,
      min: 36,
      max: 220,
      dividerColor: foregroundColor(0.2),
      persistKey: this.#persistKey ? `${this.#persistKey}.description` : undefined,
    }).bindShowB(hasDescriptions);

    this.flexCol().grow().minH(0).minW(0).size(14).child(split);
    this.own(
      effect(() => {
        const sections = this.#sections.get();
        // Only the sections list is a dependency: the selected-key check and
        // the per-row bindings must not re-run the rebuild.
        untrack(() => {
          this.#rebuild(sections);
        });
      }),
    );
    this.own(() => {
      this.#disposeBuilt();
    });
  }

  /** Undo/redo discarded the in-progress digits. The next values push must show
   *  the restored document, not the preview those keys would commit again. */
  abandonDraft(): void {
    if (this.#draftKey === null) return;
    this.#draftKey = null;
    this.#values.set({ ...this.#values.get() });
  }

  /** The categories and their rows. Replacing them rebuilds the rows (and
   *  disposes the widgets the old sections handed in); a values change does
   *  not. */
  sections(list: readonly PropertySection[]): this {
    this.#sections.set(list);
    return this;
  }

  /** The sections of rows (`sections`). */
  getSections(): readonly PropertySection[] {
    return untrack(() => this.#sections.get());
  }

  /**
   * The note shown while it has no properties ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "No properties"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no properties. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no properties (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Follows a signal of sections (see `sections`). */
  bindSections(list: ReadSignal<readonly PropertySection[]>): this {
    return this.own(effect(() => this.sections(list.get())));
  }

  /** The value of each row, by its spec's key. A key the map leaves out shows
   *  empty. Every editor updates in place; the rows are not rebuilt. */
  values(values: PropertyValues): this {
    this.#values.set(values);
    return this;
  }

  /** The values shown, by key (`values`). */
  getValues(): PropertyValues {
    return untrack(() => this.#values.get());
  }

  /** Follows a signal of values (see `values`). */
  bindValues(values: ReadSignal<PropertyValues>): this {
    return this.own(effect(() => this.values(values.get())));
  }

  /** Each key's default. A row whose value differs is drawn in bold (a key
   *  with no default counts as set, as `(Name)` does in VB6). Without
   *  defaults nothing is bold. */
  defaults(values: PropertyValues | null): this {
    this.#defaults.set(values);
    return this;
  }

  /** Each key's default (`defaults`), or null where none were given. */
  getDefaults(): PropertyValues | null {
    return untrack(() => this.#defaults.get());
  }

  /** Follows a signal of defaults (see `defaults`). */
  bindDefaults(values: ReadSignal<PropertyValues | null>): this {
    return this.own(effect(() => this.defaults(values.get())));
  }

  /** The rows a formula drives (F16 § 5): each shows its binding in place
   *  of its editor. */
  bound(bindings: readonly PropertyBinding[]): this {
    this.#bound.set(new Map(bindings.map((b) => [b.key, b])));
    return this;
  }

  /** The rows a formula drives (`bound`), one binding per key. */
  getBound(): PropertyBinding[] {
    return [...untrack(() => this.#bound.get()).values()];
  }

  /** Follows a signal of bindings (see `bound`). */
  bindBound(bindings: ReadSignal<readonly PropertyBinding[]>): this {
    return this.own(effect(() => this.bound(bindings.get())));
  }

  /** The host edits a row's formula: a bound cell clicked, `=` typed on the
   *  selected row, or `editFormula(key)`. */
  onEditFormula(handler: (request: PropertyFormulaRequest) => void): this {
    this.#onEditFormula.set(handler);
    return this;
  }

  /** Report a context press on a property row to the host. */
  onRowContext(handler: (key: string, x: number, y: number) => void): this {
    this.#onRowContext.set(handler);
    return this;
  }

  /** Ask the host to edit `key`'s formula (Edit Formula… from a menu). */
  editFormula(key: string, typed?: string, preferCustom?: boolean): boolean {
    this.#reveal(key);
    const cell = this.#cells.get(key);
    if (!cell || !this.#onEditFormula.get()) return false;
    this.#select(key);
    this.#onEditFormula.get()?.({
      key,
      bounds: cell.measure(),
      ...(typed !== undefined ? { typed } : {}),
      ...(preferCustom ? { preferCustom } : {}),
    });
    return true;
  }

  /**
   * A value was previewed, committed or cancelled in a row's editor.
   *
   * @wren-design
   */
  onEdit(handler: (edit: PropertyEdit) => void): this {
    this.#onEdit.set(handler);
    return this;
  }

  /** A `path` row's "…" button was pressed: open a picker, then hand the
   *  chosen path to `pathPicked` (nothing, when the user cancelled). Without
   *  a handler, path rows are a plain text field — give it before the
   *  sections. */
  onPickPath(handler: (request: PropertyPathRequest) => void): this {
    this.#onPickPath.set(handler);
    return this;
  }

  /** The answer to `onPickPath`: commits `path` as the row's value, exactly
   *  as typing it would (one `commit` edit). */
  pathPicked(key: string, path: string): this {
    this.#emit(key, path, "commit");
    return this;
  }

  /** A `dockLayout` row's "…" button (or Enter on the row) was pressed:
   *  open an editor, then hand the result to `valueEdited` (nothing, when
   *  the user cancelled). Without a handler, such rows are multi-line text —
   *  give it before the sections. */
  onEditValue(handler: (request: PropertyValueRequest) => void): this {
    this.#onEditValue.set(handler);
    return this;
  }

  /** The answer to `onEditValue`: commits `value` as the row's value (one
   *  `commit` edit). */
  valueEdited(key: string, value: string): this {
    this.#emit(key, value, "commit");
    return this;
  }

  /** Keys whose rows render blank because the selection disagrees on them.
   *  An edit to a blank row still emits normally, so the caller can apply it
   *  to every selected object. */
  mixed(keys: readonly string[]): this {
    this.#mixed.set(new Set(keys));
    return this;
  }

  /** The keys whose rows show blank for a multi-selection's differing values (`mixed`). */
  getMixed(): string[] {
    return [...untrack(() => this.#mixed.get())];
  }

  /** Follows a signal of mixed keys (see `mixed`). */
  bindMixed(keys: ReadSignal<readonly string[]>): this {
    return this.own(effect(() => this.mixed(keys.get())));
  }

  /** Selects the row with this key (null for none) without focusing it. A
   *  sections rebuild keeps the selection on the same key when that key still
   *  exists, so a property stays selected while the inspected object changes
   *  — the "sticky" property. */
  selectedKey(key: string | null): this {
    this.#selected.set(key);
    return this;
  }

  /** The key of the selected row, or null. */
  getSelectedKey(): string | null {
    return this.#selected.get();
  }

  /** Follows a signal of the selected key (see `selectedKey`). Pair it with
   *  `onSelect` to keep the signal following the user. */
  bindSelectedKey(key: ReadSignal<string | null>): this {
    return this.own(effect(() => this.selectedKey(key.get())));
  }

  /** The user moved to another row (or a rebuild dropped the selected one:
   *  null). */
  onSelect(handler: (key: string | null) => void): this {
    this.#onSelect.set(handler);
    return this;
  }

  /** Whether a category is collapsed. */
  isCollapsed(sectionId: string): boolean {
    return this.#collapsed.get().has(sectionId);
  }

  /** Collapse or expand a category. */
  setCollapsed(sectionId: string, collapsed: boolean): this {
    const next = new Set(this.#collapsed.get());
    if (collapsed) next.add(sectionId);
    else next.delete(sectionId);
    this.#collapsed.set(next);
    this.#renderVirtualRows();
    return this;
  }

  /** The name column's width, in px. */
  nameWidth(): number {
    return this.#nameWidth.get();
  }

  /** Set the name column's width (clamped) and persist it. */
  setNameWidth(width: number): this {
    this.#applyNameWidth(width);
    this.#persistNameWidth();
    return this;
  }

  /** The name column's width, in pixels (`setNameWidth`; the same as `nameWidth`). */
  getNameWidth(): number {
    return this.nameWidth();
  }

  /** Focus a row's editor. With `typed`, a text-shaped editor (text, multiline,
   *  number) starts a fresh value from that string — the caret lands after it
   *  and a `preview` is emitted, which is what type-to-edit from a designer
   *  needs. Returns false when the key has no editable row. */
  focusRow(key: string, typed?: string): boolean {
    this.#reveal(key);
    const editor = this.#editors.get(key);
    if (!editor) return false;
    this.#select(key);
    this.#reveal(key);
    if (typed !== undefined && isTextControl(editor)) {
      editor.editValue(typed, typed.length, typed.length);
    }
    editor.focus();
    return true;
  }

  #select(key: string | null): void {
    if (untrack(() => this.#selected.get()) === key) return;
    this.#selected.set(key);
    this.#onSelect.get()?.(key);
  }

  #emit(key: string, value: PropertyValue, phase: PropertyEdit["phase"]): void {
    this.#onEdit.get()?.({ key, value, phase });
  }

  #disposeBuilt(): void {
    while (this.#built.length) this.#built.pop()?.dispose();
    for (const widget of this.#borrowed) widget.dispose();
    this.#borrowed.clear();
    this.#virtualList = null;
    this.#virtualEntries = [];
    this.#visibleVirtual = [];
  }

  // ── Structure ─────────────────────────────────────────────────────────

  #rebuild(sections: readonly PropertySection[]): void {
    const wasVirtual = this.#virtualList !== null;
    this.#disposeBuilt();
    this.#editors.clear();
    this.#cells.clear();
    const count = sections.reduce(
      (total, section) =>
        total +
        (section.label === undefined && !section.tools?.length ? 0 : 1) +
        (section.specs?.length ?? 0) +
        (section.content?.length ?? 0),
      0,
    );
    if (count > 100) {
      this.#rows.grow().minH(0);
      const rows: RowEntry[] = [];
      for (const section of sections) {
        for (const widget of [...(section.tools ?? []), ...(section.content ?? [])])
          this.#borrowed.add(widget);
        if (section.label !== undefined || section.tools?.length)
          this.#virtualEntries.push({ id: `section:${section.id}`, section });
        for (const spec of section.specs ?? []) {
          const entry: RowEntry = { key: spec.key, section: section.id, spec, row: null };
          rows.push(entry);
          this.#virtualEntries.push({ id: `row:${spec.key}`, section, entry });
        }
        section.content?.forEach((widget, index) =>
          this.#virtualEntries.push({
            id: `content:${section.id}:${String(index)}`,
            section,
            content: widget,
          }),
        );
      }
      const list = new ListView<string>()
        .noBorder()
        .picking(false)
        .virtual({ estimateSize: ROW_HEIGHT, overscan: 1 })
        .onRowNeeded(({ index, row }) => {
          row.plain().wFull().minW(0);
          const item = itemAt(this.#visibleVirtual, index);
          if (!item) return;
          if (item.content) {
            row.child(contentRow(item.content, true));
          } else if (!item.entry) {
            row.child(
              this.#category(
                item.section,
                computed(() => !this.#collapsed.get().has(item.section.id)),
                true,
              ),
            );
          } else {
            const property = this.#row(item.entry.spec).grow().minW(0);
            item.entry.row = property;
            property.own(() => {
              if (item.entry?.row === property) item.entry.row = null;
              this.#editors.delete(
                requiredValue(item.entry, "property-grid.ts: expected item.entry").key,
              );
              this.#cells.delete(
                requiredValue(item.entry, "property-grid.ts: expected item.entry").key,
              );
            });
            row.child(property);
          }
        })
        .grow()
        .minH(0)
        .minW(0);
      this.#virtualList = list;
      this.#built.push(list);
      this.#rows.replaceChildren([list]);
      this.#rowList.set(rows);
      this.#renderVirtualRows();
      const selected = this.#selected.get();
      if (selected !== null && !rows.some((r) => r.key === selected)) this.#select(null);
      return;
    }
    if (wasVirtual) this.#rows.flexNone();
    const rows: RowEntry[] = [];
    for (const section of sections) {
      const open = computed(() => !this.#collapsed.get().has(section.id));
      const items = new Box().flexCol().bindVisible(open);
      for (const spec of section.specs ?? []) {
        const row = this.#row(spec);
        rows.push({ key: spec.key, section: section.id, row, spec });
        items.child(row);
      }
      for (const widget of section.content ?? []) items.child(contentRow(widget));
      const group = new Box().flexCol();
      if (section.label !== undefined || section.tools?.length) {
        group.child(this.#category(section, open));
      }
      this.#built.push(group.child(items));
    }
    this.#rows.replaceChildren(this.#built);
    this.#rowList.set(rows);
    // A selected key that left with the old sections is not carried over.
    const selected = this.#selected.get();
    if (selected !== null && !rows.some((r) => r.key === selected)) this.#select(null);
  }

  #renderVirtualRows(): void {
    if (!this.#virtualList) return;
    const collapsed = this.#collapsed.get();
    this.#visibleVirtual = this.#virtualEntries.filter(
      ({ section, entry, content }) => (!entry && !content) || !collapsed.has(section.id),
    );
    this.#virtualList.rows(this.#visibleVirtual.map(({ id }) => ({ id, label: "" })));
  }

  #category(section: PropertySection, open: ReadSignal<boolean>, virtual = false): Box {
    const chevron = new Icon("chevron-down").w(12).h(12).flexNone().opacity(0.7);
    chevron.own(effect(() => chevron.name(open.get() ? "chevron-down" : "chevron-right")));
    const toggle = new Button()
      .look("ghost")
      .flexRow()
      .items("center")
      .gap(2)
      .grow()
      .minW(0)
      .h(ROW_HEIGHT)
      .padL(0)
      .padR(4)
      .padY(0)
      .justify("start")
      .noBorder()
      .background(transparentColor())
      .hover(new Style().background(transparentColor()))
      .active(new Style().background(transparentColor()))
      .focusStyle(new Style().focusRing())
      .ariaLabel(section.label ?? "")
      .children([
        chevron,
        new Text(section.label ?? "").style("inline").weight(700).ellipsis().minW(0),
      ])
      .onClick(() => {
        this.setCollapsed(section.id, open.get());
      });
    toggle.own(effect(() => widgetKernel(toggle).semantics({ expanded: open.get() })));
    const row = (virtual ? new BorrowedContentBox(section.tools ?? []) : new Box())
      .flexRow()
      .items("center")
      .minH(ROW_HEIGHT)
      .padR(2)
      .gap(2)
      .background(shade())
      .borderBottom(gridline())
      .child(toggle);
    for (const tool of section.tools ?? []) row.child(tool.flexNone());
    return row;
  }

  #row(spec: PropertySpec): Box {
    const key = spec.key;
    const selected = computed(() => this.#selected.get() === key);
    const name = widgetKernel(
      new Box()
        .flexRow()
        .items("center")
        .flexNone()
        .relative()
        .bindWidth(this.#nameWidth)
        .minH(ROW_HEIGHT)
        .padL(spec.indent ? 18 : 4)
        .padR(4)
        .boxBorder()
        .background(inputColor())
        .borderRight(gridline())
        .borderBottom(gridline()),
    )
      .semantics({ role: "gridcell" })
      .bindBackground(
        computed(() =>
          !selected.get()
            ? inputColor()
            : this.#focused.get()
              ? accentColor(0.85)
              : foregroundColor(0.16),
        ),
      )
      .bindForeground(
        computed(() => (selected.get() && this.#focused.get() ? windowColor() : foregroundColor())),
      )
      .children([new Text(spec.label).style("inline").ellipsis().minW(0), this.#columnHandle()]);
    name.own(effect(() => widgetKernel(name).semantics({ selected: selected.get() })));
    const control = this.#editor(spec);
    const binding = computed(() => this.#bound.get().get(key) ?? null);
    const editor = new Box()
      .flexRow()
      .items("center")
      .grow()
      .minW(0)
      .children(Array.isArray(control) ? control : [control])
      .bindVisible(computed(() => binding.get() === null));
    const value = widgetKernel(
      new Box()
        .flexRow()
        .items("center")
        .grow()
        .minW(0)
        .minH(ROW_HEIGHT)
        .boxBorder()
        .background(inputColor())
        .borderBottom(gridline()),
    )
      .semantics({ role: "gridcell" })
      .children([
        editor,
        this.#boundCell(key, binding),
        ...(spec.bindable ? [this.#bindButton(key, selected, binding)] : []),
      ]);
    this.#cells.set(key, value);
    if (spec.kind !== "readonly" && spec.kind !== "formula") {
      const candidate: unknown = Array.isArray(control) ? control[0] : control;
      if (!(candidate instanceof Widget))
        throw new Error("PropertyGrid editable row has no widget control");
      this.#editors.set(key, candidate);
    }
    // Selecting on pointer-down, never with onClick: a press handler on the
    // row would make the ROW the renderer's press target for every click
    // inside it, starving the value cell's own controls.
    const row = widgetKernel(
      widgetKernel(new Box().flexRow().items("stretch").padL(GUTTER).background(shade()))
        .semantics({ role: "row", label: spec.ariaLabel ?? spec.label })
        .children([name, value])
        .onPointer((sample) => {
          if (sample.phase === "down") this.#select(key);
        }),
    ).onFocusEvent((event) => {
      if (event.focused) this.#select(key);
    });
    widgetKernel(row).onContextPressEvent((event) => {
      if (!this.#onRowContext.get()) return;
      this.#select(key);
      this.#onRowContext.get()?.(key, event.clientX, event.clientY);
      return { type: "prevent-default" };
    });
    return row;
  }

  /** The draggable line between the name and value columns, repeated on every
   *  row so it can be grabbed anywhere down the grid (VS's behaviour). */
  #columnHandle(): Box {
    let start = 0;
    const line = new Box()
      .absolute()
      .top(0)
      .bottom(0)
      .left(4)
      .w(1)
      .noPointer()
      .background(transparentColor())
      .parentHover(new Style().background(accentColor(0.6)));
    return new Box()
      .absolute()
      .top(0)
      .bottom(0)
      .right(-5)
      .w(9)
      .z(1)
      .ownsTouch()
      .cursor("col-resize")
      .child(line)
      .onDrag((event: DragSample) => {
        if (event.phase === "start") {
          start = this.#nameWidth.get();
          return { type: "prevent-default" };
        }
        if (event.phase === "cancel") {
          this.#applyNameWidth(start);
          return { type: "consume" };
        }
        this.#applyNameWidth(start + event.deltaX);
        if (event.phase === "move") return { type: "prevent-default" };
        this.#persistNameWidth();
        return { type: "consume" };
      });
  }

  #applyNameWidth(width: number): void {
    const total = measured(this.#rows).width;
    const max = total > 0 ? Math.max(NAME_MIN, total - GUTTER - VALUE_MIN) : Infinity;
    this.#nameWidth.set(Math.round(Math.min(max, Math.max(NAME_MIN, width))));
  }

  #persistNameWidth(): void {
    if (!this.#persistKey) return;
    widgetStateIn(this.hostServices, "PropertyGrid")?.write(
      `yore-splitter.${this.#persistKey}.columns`,
      String(this.#nameWidth.get()),
    );
  }

  #descriptionPane(): Box {
    const spec = computed(() => {
      const key = this.#selected.get();
      return this.#rowList.get().find((r) => r.key === key)?.spec ?? null;
    });
    return new Box()
      .flexCol()
      .gap(2)
      .padX(6)
      .padY(4)
      .minH(0)
      .overflow("auto")
      .background(buttonColor())
      .ariaLabel("Property description")
      .children([
        new Text().weight(700).bindText(computed(() => spec.get()?.label ?? "")),
        new Text()
          .size(13)
          .foreground(foregroundColor(0.75))
          .lineHeight(1.3)
          .bindText(computed(() => spec.get()?.description ?? "")),
      ]);
  }

  // ── Keyboard ──────────────────────────────────────────────────────────

  /** Rows the keyboard can reach: those whose category is open. */
  #visibleRows(): RowEntry[] {
    const collapsed = this.#collapsed.get();
    return this.#rowList.get().filter((r) => !collapsed.has(r.section));
  }

  #reveal(key: string): void {
    const entry = this.#rowList.get().find((r) => r.key === key);
    if (entry && this.isCollapsed(entry.section)) this.setCollapsed(entry.section, false);
    if (entry?.row?.lifecycle === "mounted") entry.row.scrollIntoView();
    else if (this.#virtualList) {
      const index = this.#visibleVirtual.findIndex((item) => item.entry === entry);
      if (index >= 0) this.#virtualList.scrollToIndex(index);
    }
  }

  /** Go into the value: text-shaped editors select their text. */
  #edit(key: string): boolean {
    // A formula-only row's "editor" is the host's formula popover.
    const kind = this.#rowList.get().find((r) => r.key === key)?.spec.kind;
    if (kind === "formula") return this.editFormula(key);
    if (kind === "dockLayout" && this.#onEditValue.get()) return this.#requestValue(key);
    this.#reveal(key);
    const editor = this.#editors.get(key);
    if (!editor) return false;
    editor.focus();
    if (isTextControl(editor)) {
      const text = editor.getValue();
      editor.setSelectionRange(0, text.length);
    }
    return true;
  }

  #onKey(event: Extract<WidgetEvent, { type: "key" }>): WidgetEventResponse | undefined {
    if (event.kind !== "down" || event.composing) return;
    const { shift, alt, ctrl, meta } = event.modifiers;
    const plain = !shift && !alt && !ctrl && !meta;
    const fromGrid = event.id === this.#body.id;
    const selected = this.#selected.get();

    // From inside an editor: Escape comes back to the grid (text editors have
    // already put their value back); arrows move rows unless typing owns them.
    if (!fromGrid) {
      if (event.key === "Escape" && plain) {
        this.#body.focus();
        return { type: "consume" };
      }
      if (event.inText) return;
    }
    if (plain && NAV_KEYS.has(event.key)) {
      const rows = this.#visibleRows();
      const index = rows.findIndex((r) => r.key === selected);
      const page = Math.max(1, Math.floor(measured(this.#body).height / ROW_HEIGHT));
      const next = itemAt(rows, navigate(event.key, index, rows.length, page));
      if (!next) return { type: "consume" };
      this.#select(next.key);
      this.#reveal(next.key);
      if (!fromGrid) this.#body.focus();
      return { type: "consume" };
    }
    if (!fromGrid) return;
    const first = itemAt(this.#visibleRows(), 0)?.key ?? null;
    if ((event.key === "Enter" || event.key === "F2") && plain && selected !== null) {
      return this.#edit(selected) ? { type: "consume" } : undefined;
    }
    if (event.key === "Tab" && plain) {
      const target = selected ?? first;
      if (target === null) return;
      this.#select(target);
      return this.#edit(target) ? { type: "consume" } : undefined;
    }
    // `=` on the selected row asks for its formula (F16 § 5.1), when the
    // host edits formulas and the row is not read-only.
    if (
      selected !== null &&
      event.key === "=" &&
      !alt &&
      !ctrl &&
      !meta &&
      this.#onEditFormula.get()
    ) {
      const entry = this.#rowList.get().find((r) => r.key === selected);
      if (entry && entry.spec.kind !== "readonly" && this.editFormula(selected, "="))
        return { type: "consume" };
    }
    // Typing on a selected text-shaped row starts editing it with that key.
    if (selected !== null && event.key.length === 1 && !alt && !ctrl && !meta) {
      const entry = this.#rowList.get().find((r) => r.key === selected);
      if (entry && TEXTUAL.has(entry.spec.kind)) {
        this.focusRow(selected, event.key);
        return { type: "consume" };
      }
    }
    return undefined;
  }

  // ── Editors ───────────────────────────────────────────────────────────

  #editor(spec: PropertySpec): Widget | readonly Widget[] {
    switch (spec.kind) {
      case "enum":
        return this.#choiceEditor(spec, spec.options, (v) => v);
      case "boolean":
        return this.#choiceEditor(spec, BOOLEAN_OPTIONS, (v) => v === "true");
      case "color":
        return this.#colorEditor(spec);
      case "text":
        return this.#liveEditor(spec, cellField(new Input({ bare: true })));
      case "multiline":
        return this.#multilineEditor(spec);
      case "readonly":
        return this.#readonlyValue(spec);
      case "formula":
        return this.#formulaValue(spec);
      case "font":
        return this.#fontEditor(spec);
      case "insets":
        return this.#insetsEditor(spec);
      case "icon":
        return this.#iconEditor(spec);
      case "list":
        return this.#listEditor(spec);
      case "path":
        return this.#pathEditor(spec);
      case "dockLayout":
        return this.#dockLayoutEditor(spec);
      case "size":
        return this.#sizeEditor(spec);
      case "segmented":
        return this.#segmentedEditor(spec);
      default:
        return this.#numberEditor(spec);
    }
  }

  /** A value for `key` as the row should show it: blank while MIXED. */
  #shown(key: string): PropertyValue | undefined {
    if (this.#mixed.get().has(key)) return undefined;
    return this.#values.get()[key];
  }

  /** Whether the row's value differs from its default (VS's "this is set"). */
  #isSet(key: string): ReadSignal<boolean> {
    return computed(() => {
      const defaults = this.#defaults.get();
      const value = this.#shown(key);
      if (!defaults || value === undefined) return false;
      return !(key in defaults && defaults[key] === value);
    });
  }

  /** A set value is bold at full strength; a default one is regular and a
   *  step dimmer. (The pixel face has no bold cut: both renderers draw its
   *  bold as the glyph doubled one pixel right — font-assets.ts.) */
  #emphasis<T extends Widget>(widget: T, key: string): T {
    const set = this.#isSet(key);
    return widget
      .bindWeight(computed(() => (set.get() ? "bold" : "normal")))
      .bindForeground(
        computed(() =>
          set.get() || this.#defaults.get() === null ? foregroundColor() : foregroundColor(0.78),
        ),
      );
  }

  /** A bound row's value: the direction glyph, `= ` and the formula, in the
   *  accent colour (dimmed, with the reason as its tooltip, while stale),
   *  ellipsized; a click asks the host to edit it. */
  #boundCell(key: string, binding: ReadSignal<PropertyBinding | null>): Box {
    const cell = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .grow()
      .minW(0)
      .padX(4)
      .cursor("pointer")
      .bindVisible(computed(() => binding.get() !== null))
      .bindForeground(
        computed(() => (binding.get()?.stale !== undefined ? accentColor(0.5) : accentColor())),
      )
      .bindTooltip(
        computed(() => {
          const stale = binding.get()?.stale;
          return stale === undefined ? "" : `Not read: ${stale}. The canvas shows its last value.`;
        }),
      )
      .onClick(() => {
        this.#select(key);
        const bounds = this.#cells.get(key)?.measure();
        if (bounds) this.#onEditFormula.get()?.({ key, bounds });
      });
    const glyph = new Icon("arrow-left").flexNone();
    glyph.own(
      effect(() => {
        glyph.name(binding.get()?.twoWay ? "arrows-horizontal" : "arrow-left");
      }),
    );
    const text = new Text().style("inline").ellipsis().minW(0).italic();
    text.own(
      effect(() => {
        const b = binding.get();
        text.text(b ? `= ${b.formula}` : "");
      }),
    );
    return cell.children([glyph, text]);
  }

  /** The row's visible way to bind it: a link glyph, shown on the selected
   *  or hovered row and filled while the row is bound. */
  #bindButton(
    key: string,
    selected: ReadSignal<boolean>,
    binding: ReadSignal<PropertyBinding | null>,
  ): Button {
    const bound = computed(() => binding.get() !== null);
    const button = new Button()
      .look("ghost")
      .flexNone()
      .minW(0)
      .w(ROW_HEIGHT - 4)
      .h(ROW_HEIGHT - 4)
      .padX(0)
      .padY(0)
      .m(1)
      .noBorder()
      .bindOpacity(computed(() => (selected.get() ? 1 : 0)))
      .bindBackground(computed(() => (bound.get() ? accentColor(0.85) : transparentColor())))
      .bindForeground(computed(() => (bound.get() ? windowColor() : foregroundColor(0.7))))
      .hover(new Style().background(accentColor(0.2)))
      .bindTooltip(computed(() => (bound.get() ? "Edit binding" : "Bind to…")))
      .bindAriaLabel(computed(() => (bound.get() ? "Edit binding" : "Bind to…")))
      .onPointer((event) => (event.phase === "down" ? { type: "prevent-default" } : undefined))
      .onClick(() => {
        this.editFormula(key);
      })
      .child(new Icon("link").w(13).h(13));
    button.parentHover(new Style().opacity(1));
    return button;
  }

  /** A formula-only row at rest: a dim hint that a formula goes here; a
   *  click asks the host for it. */
  #formulaValue(spec: FormulaPropertySpec): Text {
    return new Text("= …")
      .style("inline")
      .grow()
      .minW(0)
      .padX(4)
      .ellipsis()
      .italic()
      .cursor("pointer")
      .foreground(foregroundColor(0.4))
      .onClick(() => {
        this.editFormula(spec.key);
      });
  }

  #readonlyValue(spec: ReadonlyPropertySpec): Text {
    const span = new Text()
      .style("inline")
      .grow()
      .minW(0)
      .padX(4)
      .ellipsis()
      .bindWeight(computed(() => (this.#isSet(spec.key).get() ? "bold" : "normal")))
      .foreground(foregroundColor(0.5));
    span.own(
      effect(() => {
        const value = this.#shown(spec.key);
        span.text(value === undefined ? "" : String(value));
      }),
    );
    return span;
  }

  /** The live-preview gesture every text-shaped editor shares: each keystroke
   *  previews, Enter (single line) or a changed blur commits, and Escape puts
   *  back the value at focus and reports `cancel` if anything previewed. */
  #liveEditor<T extends TextControl>(spec: PropertySpec, input: T): T {
    let start = "";
    let previewed = false;
    this.#emphasis(input, spec.key);
    input.own(
      effect(() => {
        const value = this.#shown(spec.key);
        const text = value === undefined ? "" : String(value);
        // The parent's preview often comes back clamped (fontSize 1 → 6,
        // a control width below its minimum). Writing that into the focused
        // field replaces the digit the user just typed.
        if (this.#draftKey === spec.key && input.getValue() !== text) return;
        input.value(text);
      }),
    );
    const numeric = spec.kind === "number" || spec.kind === "size";
    const coerce = (raw: string): PropertyValue => (numeric ? Number(raw) : raw);
    input.onFocus(() => {
      start = input.getValue();
      previewed = false;
    });
    input.onInput((raw) => {
      this.#draftKey = spec.key;
      previewed = true;
      this.#emit(spec.key, coerce(raw), "preview");
    });
    input.onBlur(() => {
      if (this.#draftKey === spec.key) this.#draftKey = null;
    });
    input.onEscape(() => {
      const wasPreviewed = previewed;
      previewed = false;
      if (this.#draftKey === spec.key) this.#draftKey = null;
      input.value(start);
      if (wasPreviewed) this.#emit(spec.key, coerce(start), "cancel");
      this.#body.focus();
    });
    // A blank number is not a value: tabbing through a MIXED or empty row
    // must not commit 0. Nor is a field left as it was found — the change
    // blur of a restored (Escaped) field is not an edit.
    input.onCommit((raw) => {
      if (this.#draftKey === spec.key) this.#draftKey = null;
      if (numeric && raw.trim() === "") return;
      if (!previewed && raw === start) return;
      previewed = false;
      this.#emit(spec.key, coerce(raw), "commit");
      // Escape now returns to what the document took (possibly clamped).
      start = input.getValue();
    });
    return input;
  }

  #numberEditor(spec: NumberPropertySpec): Input {
    const input = cellField(new Input({ bare: true }))
      .type("number")
      .numericBounds({ min: spec.min, max: spec.max, step: spec.step });
    return this.#liveEditor(spec, input);
  }

  /** The number, editable only in the fixed mode, and the mode dropdown. */
  #sizeEditor(spec: SizePropertySpec): readonly Widget[] {
    const fixed = computed(() => this.#shown(spec.modeKey) === spec.fixedMode);
    const input = cellField(new Input({ bare: true }))
      .type("number")
      .numericBounds({ min: spec.min, max: spec.max, step: 1 })
      .bindReadOnly(computed(() => !fixed.get()))
      .bindOpacity(computed(() => (fixed.get() ? 1 : 0.55)));
    this.#liveEditor(spec, input);
    const mode = new Select(spec.modes)
      .subtleCaret()
      .flexNone()
      .w(MODE_WIDTH)
      .h(ROW_HEIGHT - 1)
      .padL(4)
      .padY(0)
      .size(13)
      .lineHeight(`${String(ROW_HEIGHT - 1)}px`)
      .noBorder()
      .borderLeft(gridline())
      .background(transparentColor())
      .hover(new Style().background(accentColor(0.05)))
      .noOutline()
      .ariaLabel(`${spec.label} sizing`);
    this.#emphasis(mode, spec.modeKey);
    mode.own(
      effect(() => {
        const value = this.#shown(spec.modeKey);
        mode.value(value === undefined ? "" : String(value));
      }),
    );
    mode.onChange((value) => {
      this.#emit(spec.modeKey, value, "commit");
    });
    return [input, mode];
  }

  /** A row of icon buttons, the current one held down. */
  #segmentedEditor(spec: SegmentedPropertySpec): Box {
    const buttons = spec.options.map((option) => {
      const on = computed(() => this.#shown(spec.key) === option.value);
      return new Button()
        .look("ghost")
        .flexNone()
        .h(ROW_HEIGHT - 3)
        .w(option.icon ? ROW_HEIGHT + 2 : "auto")
        .padX(option.icon ? 0 : 4)
        .padY(0)
        .minW(0)
        .justify("center")
        .tooltip(option.label)
        .ariaLabel(option.label)
        .hover(new Style().background(accentColor(0.08)))
        .bindPressed(on)
        .selectedStyle(new Style().background(accentColor(0.22)).foreground(foregroundColor()))
        .child(option.icon ? new Icon(option.icon).w(14).h(14) : new Text(option.label))
        .onClick(() => {
          this.#emit(spec.key, option.value, "commit");
        });
    });
    return widgetKernel(new Box().flexRow().items("center").gap(1).padX(3).grow().minW(0))
      .semantics({ role: "radiogroup", label: spec.label })
      .children(buttons);
  }

  /** One line at rest; grows to four while it has focus. */
  #multilineEditor(spec: MultilinePropertySpec | DockLayoutPropertySpec): TextArea {
    const area = cellField(new TextArea()).rows(1).autoGrow(1).resizable("none").padY(1);
    area.onFocus(() => area.autoGrow(4));
    area.onBlur(() => area.autoGrow(1));
    return this.#liveEditor(spec, area);
  }

  #choiceEditor(
    spec: EnumPropertySpec | BooleanPropertySpec,
    options: readonly SelectOption[],
    parse: (value: string) => PropertyValue,
  ): Select {
    const select = new Select(options)
      .subtleCaret()
      .bindCaretVisible(computed(() => this.#selected.get() === spec.key))
      .grow()
      .minW(0)
      .h(ROW_HEIGHT - 1)
      .padL(4)
      .padY(0)
      .lineHeight(`${String(ROW_HEIGHT - 1)}px`)
      .noBorder()
      .background(transparentColor())
      .hover(new Style().background(accentColor(0.05)))
      .noOutline();
    this.#emphasis(select, spec.key);
    select.own(
      effect(() => {
        const value = this.#shown(spec.key);
        select.value(value === undefined ? "" : String(value));
      }),
    );
    select.onChange((value) => {
      this.#emit(spec.key, parse(value), "commit");
    });
    return select;
  }

  /** A swatch and the colour's hex (or the spec's unset label). The swatch,
   *  or the text, opens the toolkit's picker. */
  #colorEditor(spec: ColorPropertySpec): readonly Widget[] {
    const picker = new ColorPicker().w(SWATCH_WIDTH).h(SWATCH_HEIGHT).flexNone().mL(4);
    const text = new Text()
      .style("inline")
      .grow()
      .minW(0)
      .padX(4)
      .ellipsis()
      .cursor("pointer")
      .onClick((sample) => {
        void picker.toggle(sample.bounds);
      });
    picker.own(
      effect(() => {
        const value = this.#shown(spec.key);
        const unset = value === undefined || value === "";
        // Only re-seed the swatch while the popover is closed; a values push
        // mid-gesture is this row's own preview coming back around.
        if (!picker.isOpen())
          picker.value((!unset && Color.parse(String(value))) || Color.hex("#000000"));
        picker.opacity(unset && spec.unset !== undefined ? 0.35 : 1);
        text.text(value === undefined ? "" : unset ? (spec.unset ?? "") : String(value));
      }),
    );
    this.#emphasis(text, spec.key);
    // The row's value is the colour's text form (`Color.toString()`): a theme
    // token stays a token and a light/dark pair stays a pair.
    picker.onChange((change) => {
      this.#emit(spec.key, change.value.toString(), change.phase);
    });
    if (spec.unset === undefined) return [picker, text];
    // The way back to "unset", offered on the row the user is on.
    const clear = new Button(spec.unset)
      .look("ghost")
      .size(12)
      .padX(6)
      .padY(0)
      .h(ROW_HEIGHT - 2)
      .minW(0)
      .flexNone()
      .tooltip(`Use ${spec.unset}`)
      .bindVisible(
        computed(() => {
          const value = this.#shown(spec.key);
          return this.#selected.get() === spec.key && value !== undefined && value !== "";
        }),
      )
      .onClick(() => {
        this.#emit(spec.key, "", "commit");
      });
    return [picker, text, clear];
  }

  /** A path is free text (type it, or clear it) plus the caller's picker. */
  #pathEditor(spec: PathPropertySpec): Input | readonly Widget[] {
    const input = this.#liveEditor(spec, cellField(new Input({ bare: true })));
    const pick = this.#onPickPath.get();
    if (!pick) return input;
    const browse = moreButton()
      .tooltip("Browse")
      .ariaLabel(`Choose ${spec.label}`)
      .onClick(() => {
        pick({ key: spec.key, current: String(this.#shown(spec.key) ?? "") });
      });
    return [input, browse];
  }

  /** A summary of the arrangement plus the host's editor. */
  #dockLayoutEditor(spec: DockLayoutPropertySpec): TextArea | readonly Widget[] {
    if (!this.#onEditValue.get()) return this.#multilineEditor(spec);
    const summary = this.#emphasis(
      new Text().style("inline").padX(4).ellipsis().minW(0).grow(),
      spec.key,
    );
    summary.own(
      effect(() => {
        const value = this.#shown(spec.key);
        summary.text(value === undefined ? "" : describeDockLayout(String(value)));
      }),
    );
    const open = moreButton()
      .tooltip(`Edit ${spec.label}`)
      .ariaLabel(`Edit ${spec.label}`)
      .onClick(() => {
        this.#requestValue(spec.key);
      });
    return [summary, open];
  }

  #requestValue(key: string): boolean {
    const ask = this.#onEditValue.get();
    if (!ask || this.#mixed.get().has(key)) return false;
    this.#reveal(key);
    ask({ key, current: String(this.#values.get()[key] ?? "") });
    return true;
  }

  #fontEditor(spec: FontPropertySpec): readonly Widget[] {
    return this.#popoverRow(
      spec,
      (value) => describePropertyFont(parsePropertyFont(value), spec.families),
      (start, preview) => fontPanel(spec, parsePropertyFont(start), preview),
    );
  }

  #insetsEditor(spec: InsetsPropertySpec): readonly Widget[] {
    return this.#popoverRow(
      spec,
      (value) => describeInsets(value),
      (start, preview) => insetsPanel(start, preview),
    );
  }

  #iconEditor(spec: IconPropertySpec): readonly Widget[] {
    return this.#popoverRow(
      spec,
      (value) => value || "(none)",
      (start, preview) => iconPanel(spec.icons, start, preview),
    );
  }

  #listEditor(spec: ListPropertySpec): readonly Widget[] {
    return this.#popoverRow(
      spec,
      (value) => describePropertyList(value),
      (start, preview) => {
        const area = new TextArea()
          .rows(6)
          .w(NUMBER_WIDTH * 3)
          .value(start);
        area.onInput((raw) => {
          preview(raw);
        });
        return { content: area, value: () => area.getValue(), focus: () => area.focus() };
      },
    );
  }

  /** A summary label and a "…" button that opens an editor panel in an
   *  anchored popover. Changes preview as they happen; OK commits; Escape,
   *  Cancel or a click away report `cancel` with the value the popover
   *  opened on — the same gesture the colour row has. */
  #popoverRow(
    spec: PropertySpec,
    summarize: (value: string) => string,
    panel: (
      start: string,
      preview: (value: string) => void,
    ) => { content: Widget; value: () => string; focus: () => void },
  ): readonly Widget[] {
    const summary = this.#emphasis(
      new Text().style("inline").padX(4).ellipsis().minW(0).grow(),
      spec.key,
    );
    summary.own(
      effect(() => {
        const value = this.#shown(spec.key);
        summary.text(value === undefined ? "" : summarize(String(value)));
      }),
    );
    const open = moreButton().tooltip(`Edit ${spec.label}`).ariaLabel(`Edit ${spec.label}`);
    let close: (() => void) | null = null;
    open.onClick((sample) => {
      if (close) return;
      const start = String(this.#shown(spec.key) ?? "");
      let settled = false;
      let current = start;
      const built = panel(start, (value) => {
        current = value;
        this.#emit(spec.key, value, "preview");
      });
      const finish = (phase: "commit" | "cancel") => {
        if (settled) return;
        settled = true;
        this.#emit(spec.key, phase === "commit" ? built.value() : start, phase);
        const done = close;
        close = null;
        done?.();
        open.focus();
      };
      const ok = new Button("OK").onClick(() => {
        finish("commit");
      });
      const cancel = new Button("Cancel").onClick(() => {
        finish("cancel");
      });
      // The colour picker's popover face, so every editor popover matches.
      const body = widgetKernel(
        new Box()
          .flexCol()
          .gap(8)
          .p(8)
          .border(accentColor(0.55))
          .background(windowColor())
          .shadow(accentColor(0.2), 2, 2, 0),
      )
        .semantics({ role: "dialog", label: spec.label })
        .children([
          built.content,
          new Box().flexRow().justify("end").gap(6).children([cancel, ok]),
        ]);
      void import("./popover.ts").then(({ openPopover }) => {
        const handle = openPopover(
          {
            anchor: sample.bounds,
            content: body,
            trigger: open,
            placement: "bottom-end",
            band: "menu",
            // Escape and a click away land here: abandon, unless OK already
            // settled it. `current` differs from `start` only if previews ran.
          },
          widgetKernel(open).requireEnvironment(),
        ).onDismiss(() => {
          if (!settled && current !== start) finish("cancel");
          settled = true;
          close = null;
        });
        close = () => {
          handle.close();
        };
        built.focus();
      });
    });
    return [summary, open];
  }
}

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const TEXTUAL = new Set<PropertySpec["kind"]>(["text", "multiline", "number", "path", "size"]);

function navigate(key: string, current: number, count: number, page: number): number {
  if (count <= 0) return -1;
  const last = count - 1;
  if (current < 0) return key === "ArrowUp" || key === "End" || key === "PageUp" ? last : 0;
  switch (key) {
    case "ArrowUp":
      return Math.max(0, current - 1);
    case "ArrowDown":
      return Math.min(last, current + 1);
    case "Home":
      return 0;
    case "End":
      return last;
    case "PageUp":
      return Math.max(0, current - page);
    default:
      return Math.min(last, current + page);
  }
}

/** A text-shaped editor that IS the value cell: borderless, transparent, the
 *  grid's type size, no focus ring (the selected row already says where you
 *  are). */
function cellField<T extends TextControl>(field: T): T {
  return field
    .grow()
    .minW(0)
    .h(ROW_HEIGHT - 1)
    .padX(4)
    .padY(0)
    .size(14)
    .noBorder()
    .rounded(0)
    .background(transparentColor())
    .noOutline()
    .focusStyle(new Style().background(accentColor(0.04)));
}

/** A category's extra content, laid in the value area with the gutter beside it. */
function contentRow(widget: Widget, virtual = false): Box {
  return new Box()
    .flexRow()
    .padL(GUTTER)
    .background(shade())
    .child(
      (virtual ? new BorrowedContentBox([widget]) : new Box())
        .flexCol()
        .grow()
        .minW(0)
        .padX(6)
        .padT(2)
        .padB(6)
        .background(inputColor())
        .borderBottom(gridline())
        .child(widget),
    );
}

/** The "…" affordance of the font, list and path rows — an icon, never a
 *  text glyph. */
function moreButton(): Button {
  return new Button()
    .look("ghost")
    .flexNone()
    .h(ROW_HEIGHT - 2)
    .padX(4)
    .padY(0)
    .minW(0)
    .mR(1)
    .child(new Icon("more-horizontal").w(14).h(14).flexNone());
}

/** The font row's editor: family, size, and the three style switches. Every
 *  change previews the whole font. */
function fontPanel(
  spec: FontPropertySpec,
  start: PropertyFont,
  preview: (value: string) => void,
): { content: Widget; value: () => string; focus: () => void } {
  let font = start;
  const report = (next: Partial<PropertyFont>) => {
    font = { ...font, ...next };
    preview(formatPropertyFont(font));
  };
  const family = new Select(spec.families).minW(SELECT_MIN_WIDTH * 2).value(font.family);
  family.onChange((value) => {
    report({ family: value });
  });
  const size = new Input({ bare: true })
    .type("number")
    .numericBounds({ min: spec.minSize ?? 6, max: spec.maxSize ?? 96, step: 1 })
    .w(NUMBER_WIDTH)
    .value(String(font.size));
  size.onInput((raw) => {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(n) && n > 0) report({ size: n });
  });
  const style = (label: string, key: "bold" | "italic" | "underline") => {
    const box = new Checkbox(label, font[key]);
    box.onChange((checked) => {
      report({ [key]: checked });
    });
    return box;
  };
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 48, labelAlign: "left", gap: 8, align: "center" });
  const content = new Box()
    .flexCol()
    .gap(6)
    .children([
      row("Font", family),
      row("Size", size),
      new Box()
        .flexRow()
        .gap(10)
        .children([
          style("Bold", "bold"),
          style("Italic", "italic"),
          style("Underline", "underline"),
        ]),
    ]);
  return { content, value: () => formatPropertyFont(font), focus: () => family.focus() };
}

/** How an insets row reads at rest: the value, or a word for nothing. */
function describeInsets(value: string): string {
  const insets = Insets.parse(value);
  if (!insets) return value;
  return insets.toString() === "0" ? "None" : insets.toString();
}

/** Top, Right, Bottom and Left fields, or one field while every side is the
 *  same (Figma's padding control). Each change previews the CSS-style text. */
function insetsPanel(
  start: string,
  preview: (value: string) => void,
): { content: Widget; value: () => string; focus: () => void } {
  let insets = Insets.parse(start) ?? Insets.all(0);
  const same = signal(
    insets.top === insets.right && insets.top === insets.bottom && insets.top === insets.left,
  );
  const sides = ["top", "right", "bottom", "left"] as const;
  const SIDE_LABELS = { top: "Top", right: "Right", bottom: "Bottom", left: "Left" } as const;
  const field = (label: string, read: () => number, write: (n: number) => void) => {
    const input = new Input({ bare: true })
      .type("number")
      .numericBounds({ min: 0, max: 999, step: 1 })
      .w(NUMBER_WIDTH)
      .ariaLabel(label)
      .value(String(read()));
    input.onInput((raw) => {
      const n = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(n) || n < 0) return;
      write(n);
      preview(insets.toString());
    });
    return input;
  };
  const fields = sides.map((side) =>
    field(
      SIDE_LABELS[side],
      () => insets[side],
      (n) => {
        insets = new Insets(
          side === "top" ? n : insets.top,
          side === "right" ? n : insets.right,
          side === "bottom" ? n : insets.bottom,
          side === "left" ? n : insets.left,
        );
      },
    ),
  );
  const all = field(
    "Every side",
    () => insets.top,
    (n) => {
      insets = Insets.all(n);
      fields.forEach((f, i) => f.value(String(insets[sides[i] ?? "top"])));
    },
  );
  const row = (label: string, control: Widget) =>
    new FormRow(label, control, { labelWidth: 48, labelAlign: "left", gap: 8, align: "center" });
  const each = new Box()
    .flexCol()
    .gap(6)
    .children(sides.map((side, i) => row(SIDE_LABELS[side], fields[i] ?? all)))
    .bindVisible(computed(() => !same.get()));
  const one = new Box()
    .flexCol()
    .children([row("All", all)])
    .bindVisible(same);
  const linked = new Checkbox("Same on every side", same.get());
  linked.onChange((checked) => {
    same.set(checked);
    if (!checked) return;
    insets = Insets.all(insets.top);
    all.value(String(insets.top));
    fields.forEach((f) => f.value(String(insets.top)));
    preview(insets.toString());
  });
  const content = new Box().flexCol().gap(8).children([linked, one, each]);
  return {
    content,
    value: () => insets.toString(),
    focus: () => {
      (same.get() ? all : (fields[0] ?? all)).focus();
    },
  };
}

/** A searchable palette of the names the host supplied for an icon row. */
function iconPanel(
  icons: readonly string[],
  start: string,
  preview: (value: string) => void,
): { content: Widget; value: () => string; focus: () => void } {
  const chosen = signal(start);
  const query = signal("");
  const search = new Input({ bare: true })
    .ariaLabel("Search icons")
    .placeholder("Search icons")
    .w(360)
    .onInput((value) => {
      query.set(value.trim().toLowerCase());
    });
  const choices = ["", ...icons.filter((name) => name !== "")];
  const palette = new Box()
    .flexRow()
    .wrap()
    .gap(4)
    .w(360)
    .maxH(230)
    .scrollY()
    .children(
      choices.map((name) =>
        new Button()
          .look("ghost")
          .w(68)
          .h(48)
          .flexNone()
          .flexCol()
          .items("center")
          .justify("center")
          .gap(2)
          .padX(3)
          .ariaLabel(name ? `Choose ${name}` : "Choose no icon")
          .tooltip(name || "No icon")
          .bindPressed(computed(() => chosen.get() === name))
          .bindVisible(computed(() => !query.get() || name.toLowerCase().includes(query.get())))
          .children([
            ...(name ? [new Icon(name).w(18).h(18).flexNone()] : []),
            new Text(name || "None").size(11).ellipsis().w(62),
          ])
          .onClick(() => {
            chosen.set(name);
            preview(name);
          }),
      ),
    );
  return {
    content: new Box().flexCol().gap(6).children([search, palette]),
    value: () => chosen.get(),
    focus: () => search.focus(),
  };
}

/** A widget's box, or an empty one when it is unmounted or the renderer
 *  reports no geometry (the headless recording renderer). */
function measured(widget: Widget): { width: number; height: number } {
  if (widget.lifecycle !== "mounted") return { width: 0, height: 0 };
  try {
    return widget.measure();
  } catch {
    return { width: 0, height: 0 };
  }
}

function isTextControl(widget: Widget): widget is TextControl {
  return typeof (widget as TextControl).editValue === "function";
}
