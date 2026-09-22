// Retained PropertyGrid widget (Wrench roadmap I8).
//
// A two-column name/value inspector over a typed spec: the caller hands in a
// reactive list of SECTIONS (each a caption band plus its property rows) and a
// reactive record of VALUES, and gets back immutable `{ key, value, phase }`
// edits. No getters/setters cross the boundary — a row is described, never
// wired, so the same description drives an undo step, a script verb, or a
// generated object model.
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
// Shipped kinds are the three Burst exercises today: `number`, `enum`, `color`.
// The union is additive; Wrench's Properties window (plan F2/F3) grows it with
// `text`/`multiline`, `boolean`, `readonly`, `font`, `list` and `path`, plus
// per-spec `category`/`description` feeding an Alphabetic/Categorized toggle
// and a description strip. None of those need this contract to change shape.
//
// The color editor is the one native `<input type="color">` left in a property
// row; it is isolated in `#colorEditor` so roadmap I9's `ColorPicker` popover
// replaces exactly one function.

import { effect, signal, type ReadSignal, type Signal } from "../reactive.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { FormRow } from "./form-row.ts";
import { Input } from "./input.ts";
import { SectionHeader } from "./section-header.ts";
import { Select } from "./select.ts";
import type { SelectOption } from "./select-types.ts";
import { Span } from "./span.ts";
import { type Widget, foregroundColor, transparentColor } from "./widget.ts";

/** What a property row reads and writes. */
export type PropertyValue = string | number;

/** Values by spec key. A key the record omits renders as empty. */
export type PropertyValues = Readonly<Record<string, PropertyValue>>;

interface PropertySpecBase {
  readonly key: string;
  readonly label: string;
}

/** A numeric row — a spinner honouring the spec's bounds. */
export interface NumberPropertySpec extends PropertySpecBase {
  readonly kind: "number";
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

/** A closed choice — rendered as the OS `Select`. */
export interface EnumPropertySpec extends PropertySpecBase {
  readonly kind: "enum";
  readonly options: readonly SelectOption[];
}

/** A color row — a swatch the user opens to pick a `#rrggbb`. */
export interface ColorPropertySpec extends PropertySpecBase {
  readonly kind: "color";
}

export type PropertySpec = NumberPropertySpec | EnumPropertySpec | ColorPropertySpec;

/** One caption band and the rows under it. `content` is the composition slot
 *  for the affordances a property row cannot express (an align bar, a row of
 *  style chips, a button) — not a styling escape hatch. */
export interface PropertySection {
  readonly id: string;
  /** Omitted → the rows sit flush, with no caption. */
  readonly label?: string;
  /** `band` (default) is the uppercase caption that opens a group; `item`
   *  is the plain bold header of one repeated entry inside a group. */
  readonly header?: "band" | "item";
  /** Trailing header affordances (Burst's Effects "+ Add"). */
  readonly tools?: readonly Widget[];
  readonly specs?: readonly PropertySpec[];
  /** Extra content below the rows. */
  readonly content?: readonly Widget[];
}

/** `preview` fires continuously while a value is being dragged or typed;
 *  `commit` fires once when the gesture ends (blur, Enter, a picked option). */
export interface PropertyEdit {
  readonly key: string;
  readonly value: PropertyValue;
  readonly phase: "preview" | "commit";
}

const COLOR_WIDTH = 44;
const COLOR_HEIGHT = 22;
const NUMBER_WIDTH = 64;
const SELECT_MIN_WIDTH = 92;

export class PropertyGrid extends Box {
  readonly #sections: Signal<readonly PropertySection[]> = signal<readonly PropertySection[]>([]);
  readonly #values: Signal<PropertyValues> = signal<PropertyValues>({});
  readonly #built: WidgetNode[] = [];
  #onEdit: ((edit: PropertyEdit) => void) | null = null;

  constructor() {
    super();
    this.flexCol().gap(4).padX(8).padY(6);
    this.own(
      effect(() => {
        const sections = this.#sections.get();
        this.#rebuild(sections);
      }),
    );
    this.own(() => this.#disposeBuilt());
  }

  sections(list: readonly PropertySection[]): this {
    this.#sections.set(list);
    return this;
  }

  bindSections(list: ReadSignal<readonly PropertySection[]>): this {
    return this.own(effect(() => this.sections(list.get())));
  }

  values(values: PropertyValues): this {
    this.#values.set(values);
    return this;
  }

  bindValues(values: ReadSignal<PropertyValues>): this {
    return this.own(effect(() => this.values(values.get())));
  }

  onEdit(handler: (edit: PropertyEdit) => void): this {
    this.#onEdit = handler;
    return this;
  }

  #emit(key: string, value: PropertyValue, phase: PropertyEdit["phase"]): void {
    this.#onEdit?.({ key, value, phase });
  }

  #disposeBuilt(): void {
    while (this.#built.length) this.#built.pop()?.dispose();
  }

  #rebuild(sections: readonly PropertySection[]): void {
    this.#disposeBuilt();
    for (const section of sections) {
      if (section.label !== undefined || section.tools?.length) {
        this.#built.push(this.#header(section));
      }
      for (const spec of section.specs ?? []) this.#built.push(this.#row(spec));
      for (const widget of section.content ?? []) this.#built.push(widget);
    }
    this.replaceChildren(this.#built);
  }

  #header(section: PropertySection): Box {
    const label = section.label ?? "";
    const box = new Box().flexRow().items("center").justify("between");
    if (section.header === "item") {
      box.mT(4).weight(700).child(new Span(label));
    } else {
      box
        .mT(6)
        .padT(4)
        .borderTop(foregroundColor(0.12))
        .uppercase()
        .opacity(0.6)
        .child(new SectionHeader(label).letterSpacing(0.04));
    }
    for (const tool of section.tools ?? []) box.child(tool);
    return box;
  }

  #row(spec: PropertySpec): FormRow {
    const control =
      spec.kind === "enum"
        ? this.#enumEditor(spec)
        : spec.kind === "color"
          ? this.#colorEditor(spec)
          : this.#numberEditor(spec);
    const row = new FormRow(spec.label, control, {
      labelWidth: "auto",
      labelAlign: "left",
      justify: "between",
      align: "center",
      gap: 8,
    });
    row.labelWidget.opacity(0.8);
    return row;
  }

  /** The live-preview gesture both text-shaped editors share: every keystroke
   *  or drag previews, the change event commits the step. */
  #liveEditor(spec: PropertySpec, input: Input): Input {
    input.own(
      effect(() => {
        const value = this.#values.get()[spec.key];
        input.value(value === undefined ? "" : String(value));
      }),
    );
    const coerce = (raw: string): PropertyValue => (spec.kind === "number" ? Number(raw) : raw);
    input.onInput((raw) => this.#emit(spec.key, coerce(raw), "preview"));
    input.onCommit((raw) => this.#emit(spec.key, coerce(raw), "commit"));
    return input;
  }

  #numberEditor(spec: NumberPropertySpec): Input {
    const input = new Input({ bare: true })
      .type("number")
      .numericBounds({ min: spec.min, max: spec.max, step: spec.step })
      .w(NUMBER_WIDTH);
    return this.#liveEditor(spec, input);
  }

  /** The lone native color input left in a property row — roadmap I9 replaces
   *  this function body with the `ColorPicker` popover. */
  #colorEditor(spec: ColorPropertySpec): Input {
    const input = new Input({ bare: true })
      .type("color")
      .w(COLOR_WIDTH)
      .h(COLOR_HEIGHT)
      .padX(0)
      .padY(0)
      .border(foregroundColor(0.3))
      .bg(transparentColor())
      .cursor("pointer");
    return this.#liveEditor(spec, input);
  }

  #enumEditor(spec: EnumPropertySpec): Select {
    const select = new Select(spec.options).minW(SELECT_MIN_WIDTH);
    select.own(
      effect(() => {
        const value = this.#values.get()[spec.key];
        select.value(value === undefined ? "" : String(value));
      }),
    );
    select.onChange((value) => this.#emit(spec.key, value, "commit"));
    return select;
  }
}
