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
// Shipped kinds: `number`, `enum`, `color` (Burst) plus `text`, `multiline`,
// `boolean` and `readonly` (Wrench's Properties window, plan F2) and `font`,
// `list` and `path` (Wrench F3). The union is additive. A value is always a
// scalar: a font row's value is `formatPropertyFont`'s string (all five facts
// in ONE edit, so one undo step), a list row's is its items one per line, and
// a path row's is the path text. Every spec may carry
// `category`/`description`; the grid itself is blind to both — an
// Alphabetic/Categorized toggle and a description strip are app composition
// over the same specs (the app groups specs into sections, and reads the
// selected key's description). What the grid DOES own for that composition:
// a bound SELECTED KEY (the row the user is on — it survives a sections
// rebuild when the key still exists, which is what makes a property "sticky"
// across object changes), `focusRow(key, typed?)` for type-to-edit, a set of
// MIXED keys whose rows render blank (a multi-selection whose values differ),
// and `collapsible` sections whose collapsed state survives rebuilds.
//
// The color row is a `ColorPicker` (roadmap I9) — the swatch button whose
// popover carries the palette, the theme tokens and a hex field. It is the one
// editor that can also ABANDON a gesture, which is where `phase: "cancel"`
// comes from: a caller that applied previews puts them back, and records no
// undo step for a choice the user never made.

import { computed, effect, signal, untrack, type ReadSignal, type Signal } from "../reactive.ts";
import {
  describePropertyFont,
  describePropertyList,
  formatPropertyFont,
  parsePropertyFont,
  type PropertyFont,
} from "../property-font.ts";
import { Button } from "./button.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { Checkbox } from "./checkbox.ts";
import { ColorPicker } from "./color-picker.ts";
import { FormRow } from "./form-row.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Input } from "./input.ts";
import { SectionHeader } from "./section-header.ts";
import { Select } from "./select.ts";
import type { SelectOption } from "./select-types.ts";
import { Span } from "./span.ts";
import { TextArea } from "./text-area.ts";
import type { TextControl } from "./text-control.ts";
import {
  type StyleRefinement,
  type Widget,
  accentColor,
  foregroundColor,
  windowColor,
} from "./widget.ts";

/** What a property row reads and writes. */
export type PropertyValue = string | number | boolean;

/** Values by spec key. A key the record omits renders as empty. */
export type PropertyValues = Readonly<Record<string, PropertyValue>>;

interface PropertySpecBase {
  readonly key: string;
  readonly label: string;
  /** Grouping hint for a Categorized view — the grid does not read it. */
  readonly category?: string;
  /** Shown by a description strip the app composes — the grid does not read it. */
  readonly description?: string;
}

/** A free-text row — a bare field that previews every keystroke. */
export interface TextPropertySpec extends PropertySpecBase {
  readonly kind: "text";
}

/** A multi-line text row — an auto-growing text area. */
export interface MultilinePropertySpec extends PropertySpecBase {
  readonly kind: "multiline";
}

/** An on/off row — a checkbox that commits on every toggle. */
export interface BooleanPropertySpec extends PropertySpecBase {
  readonly kind: "boolean";
}

/** A value the user can read but not edit. */
export interface ReadonlyPropertySpec extends PropertySpecBase {
  readonly kind: "readonly";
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

/** A color row — a swatch the user opens to pick a `#rrggbb`. With `unset`,
 *  the row also offers that label as a way to clear the value: it commits the
 *  empty string, and an empty (or missing) value dims the swatch. Wrench's
 *  "theme" colours ride on it — `""` means "follow the theme tokens". */
export interface ColorPropertySpec extends PropertySpecBase {
  readonly kind: "color";
  readonly unset?: string;
}

/** A font row — a summary plus a "…" button opening a family/size/style
 *  editor. The value is `formatPropertyFont`'s string; `families` lists the
 *  faces on offer (value = what the caller stores, label = what it shows). */
export interface FontPropertySpec extends PropertySpecBase {
  readonly kind: "font";
  readonly families: readonly SelectOption[];
  readonly minSize?: number;
  readonly maxSize?: number;
}

/** A list of strings — an item count plus a "…" button opening a text area
 *  with one item per line. The value is the items joined with `\n`. */
export interface ListPropertySpec extends PropertySpecBase {
  readonly kind: "list";
}

/** A file path — a text field plus, when the grid has a picker
 *  (`pickPath`), a "…" button that asks it for one. */
export interface PathPropertySpec extends PropertySpecBase {
  readonly kind: "path";
}

export type PropertySpec =
  | NumberPropertySpec
  | EnumPropertySpec
  | ColorPropertySpec
  | TextPropertySpec
  | MultilinePropertySpec
  | BooleanPropertySpec
  | ReadonlyPropertySpec
  | FontPropertySpec
  | ListPropertySpec
  | PathPropertySpec;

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
  /** The band gets a chevron and folds its rows away; the folded state is
   *  remembered by section id across rebuilds. */
  readonly collapsible?: boolean;
}

/** `preview` fires continuously while a value is being dragged or typed;
 *  `commit` fires once when the gesture ends (blur, Enter, a picked option);
 *  `cancel` fires when an editor that can be dismissed was (the color popover's
 *  Escape or click-away) and carries the value the gesture STARTED with, so a
 *  caller that has been applying previews can restore it. Only editors that can
 *  be abandoned ever emit it — a number field never does. */
export interface PropertyEdit {
  readonly key: string;
  readonly value: PropertyValue;
  readonly phase: "preview" | "commit" | "cancel";
}

const COLOR_WIDTH = 44;
const COLOR_HEIGHT = 22;
const NUMBER_WIDTH = 64;
const SELECT_MIN_WIDTH = 92;

export class PropertyGrid extends Box {
  readonly #sections: Signal<readonly PropertySection[]> = signal<readonly PropertySection[]>([]);
  readonly #values: Signal<PropertyValues> = signal<PropertyValues>({});
  readonly #built: WidgetNode[] = [];
  readonly #mixed: Signal<ReadonlySet<string>> = signal<ReadonlySet<string>>(new Set());
  readonly #collapsed = new Set<string>();
  /** Row editors by key, for focusRow — rebuilt with the sections. */
  readonly #editors = new Map<string, Widget>();
  /** Rows read this one; a bound external signal is mirrored both ways so
   *  binding after the rows were built still reaches them. */
  readonly #selected: Signal<string | null> = signal<string | null>(null);
  #selectedSource: Signal<string | null> | null = null;
  #onEdit: ((edit: PropertyEdit) => void) | null = null;
  #pickPath: ((key: string, current: string) => Promise<string | null>) | null = null;
  /** The row currently taking keystrokes. Its values echo must not replace them. */
  #draftKey: string | null = null;

  /** Undo/redo discarded the in-progress digits. The next values push must show
   *  the restored document, not the preview those keys would commit again. */
  abandonDraft(): void {
    if (this.#draftKey === null) return;
    this.#draftKey = null;
    this.#values.set({ ...this.#values.get() });
  }

  constructor() {
    super();
    this.flexCol().gap(4).padX(8).padY(6);
    this.own(
      effect(() => {
        const sections = this.#sections.get();
        // Only the sections list is a dependency: the selected-key check and
        // the per-row bindings must not re-run the rebuild.
        untrack(() => this.#rebuild(sections));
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

  /** How a `path` row's "…" button chooses a file: the caller opens its
   *  picker and resolves the chosen path, or null when the user cancelled.
   *  Without one, path rows are a plain text field. Set before the sections. */
  pickPath(handler: (key: string, current: string) => Promise<string | null>): this {
    this.#pickPath = handler;
    return this;
  }

  /** Keys whose rows render blank because the selection disagrees on them.
   *  An edit to a blank row still emits normally, so the caller can apply it
   *  to every selected object. */
  mixed(keys: ReadonlySet<string>): this {
    this.#mixed.set(new Set(keys));
    return this;
  }

  bindMixed(keys: ReadSignal<ReadonlySet<string>>): this {
    return this.own(effect(() => this.mixed(keys.get())));
  }

  /** The row the user is on. The grid writes it when a row's editor takes
   *  focus or its label is pressed; the caller may write it too. A sections
   *  rebuild keeps the highlight on the same key when that key still exists
   *  (nothing is focused by a rebuild), so a property stays selected while
   *  the inspected object changes. */
  bindSelectedKey(value: Signal<string | null>): this {
    // Row selection is opt-in: a grid nobody asked to track (Burst's) keeps
    // its rows exactly as they were — no highlight, no label-to-editor focus.
    const rebuild = this.#selectedSource === null;
    this.#selectedSource = value;
    this.own(effect(() => this.#selected.set(value.get())));
    if (rebuild) untrack(() => this.#rebuild(this.#sections.get()));
    return this;
  }

  #select(key: string | null): void {
    this.#selected.set(key);
    this.#selectedSource?.set(key);
  }

  selectedKey(): string | null {
    return this.#selected.get();
  }

  /** Focus a row's editor. With `typed`, a text-shaped editor (text, multiline,
   *  number) starts a fresh value from that string — the caret lands after it
   *  and a `preview` is emitted, which is what type-to-edit from a designer
   *  needs. Returns false when the key has no editable row. */
  focusRow(key: string, typed?: string): boolean {
    const editor = this.#editors.get(key);
    if (!editor) return false;
    this.#select(key);
    if (typed !== undefined && isTextControl(editor)) {
      editor.editValue(typed, typed.length, typed.length);
    }
    editor.focus();
    return true;
  }

  #emit(key: string, value: PropertyValue, phase: PropertyEdit["phase"]): void {
    this.#onEdit?.({ key, value, phase });
  }

  #disposeBuilt(): void {
    while (this.#built.length) this.#built.pop()?.dispose();
  }

  #rebuild(sections: readonly PropertySection[]): void {
    this.#disposeBuilt();
    this.#editors.clear();
    const live = new Set<string>();
    for (const section of sections) {
      const folded = signal(section.collapsible === true && this.#collapsed.has(section.id));
      if (section.label !== undefined || section.tools?.length) {
        this.#built.push(this.#header(section, folded));
      }
      for (const spec of section.specs ?? []) {
        live.add(spec.key);
        this.#built.push(this.#row(spec).bindHidden(folded));
      }
      for (const widget of section.content ?? []) this.#built.push(widget.bindHidden(folded));
    }
    this.replaceChildren(this.#built);
    // A selected key that left with the old sections is not carried over.
    const selected = this.#selected.get();
    if (selected !== null && !live.has(selected)) this.#select(null);
  }

  #header(section: PropertySection, folded: Signal<boolean>): Box {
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
    if (section.collapsible) {
      const chevron = new Icon("chevron-down").w(12).h(12).flexNone();
      chevron.own(effect(() => chevron.name(folded.get() ? "chevron-right" : "chevron-down")));
      box
        .cursor("pointer")
        .insert(chevron, 0)
        .onClick(() => {
          const next = !folded.get();
          folded.set(next);
          if (next) this.#collapsed.add(section.id);
          else this.#collapsed.delete(section.id);
        });
    }
    for (const tool of section.tools ?? []) box.child(tool);
    return box;
  }

  #row(spec: PropertySpec): FormRow {
    const control = this.#editor(spec);
    const editable = spec.kind !== "readonly";
    const row = new FormRow(spec.label, control, {
      labelWidth: "auto",
      labelAlign: "left",
      justify: "between",
      align: "center",
      gap: 8,
    });
    row.labelWidget.opacity(0.8);
    if (editable) this.#editors.set(spec.key, Array.isArray(control) ? control[0]! : control);
    if (this.#selectedSource === null) return row;
    const selected = computed(() => this.#selected.get() === spec.key);
    // Selecting on pointer-down, not with onClick: a press handler on the
    // row would make the ROW the renderer's press target for every click
    // inside it, and a checkbox (which has no press handler of its own)
    // would never see its toggle.
    row
      .selected(selected, (style: StyleRefinement) => style.bg(accentColor(0.12)))
      .onPointer((sample) => {
        if (sample.phase === "down") this.#select(spec.key);
      });
    const editor = this.#editors.get(spec.key);
    if (editor) {
      if (isTextControl(editor)) editor.onFocus(() => this.#select(spec.key));
      row.labelWidget.onClick(() => {
        editor.focus();
      });
    }
    return row;
  }

  #editor(spec: PropertySpec): Widget | readonly Widget[] {
    switch (spec.kind) {
      case "enum":
        return this.#enumEditor(spec);
      case "color":
        return this.#colorEditor(spec);
      case "text":
        return this.#liveEditor(spec, new Input({ bare: true }).w(NUMBER_WIDTH * 2));
      case "multiline":
        return this.#liveEditor(spec, new TextArea().autoGrow(4).w(NUMBER_WIDTH * 2));
      case "boolean":
        return this.#booleanEditor(spec);
      case "readonly":
        return this.#readonlyRow(spec);
      case "font":
        return this.#fontEditor(spec);
      case "list":
        return this.#listEditor(spec);
      case "path":
        return this.#pathEditor(spec);
      default:
        return this.#numberEditor(spec);
    }
  }

  /** A value for `key` as the row should show it: blank while MIXED. */
  #shown(key: string): PropertyValue | undefined {
    if (this.#mixed.get().has(key)) return undefined;
    return this.#values.get()[key];
  }

  #booleanEditor(spec: BooleanPropertySpec): Checkbox {
    const box = new Checkbox();
    box.own(effect(() => box.checked(this.#shown(spec.key) === true)));
    box.onChange((checked) => this.#emit(spec.key, checked, "commit"));
    return box;
  }

  #readonlyRow(spec: ReadonlyPropertySpec): Span {
    const span = new Span().opacity(0.7).ellipsis();
    span.own(
      effect(() => {
        const value = this.#shown(spec.key);
        span.text(value === undefined ? "" : String(value));
      }),
    );
    return span;
  }

  /** The live-preview gesture both text-shaped editors share: every keystroke
   *  or drag previews, the change event commits the step. */
  #liveEditor<T extends TextControl>(spec: PropertySpec, input: T): T {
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
    const coerce = (raw: string): PropertyValue => (spec.kind === "number" ? Number(raw) : raw);
    input.onInput((raw) => {
      this.#draftKey = spec.key;
      this.#emit(spec.key, coerce(raw), "preview");
    });
    input.onBlur(() => {
      if (this.#draftKey === spec.key) this.#draftKey = null;
    });
    // A blank number is not a value: tabbing through a MIXED or empty row
    // must not commit 0.
    input.onCommit((raw) => {
      if (this.#draftKey === spec.key) this.#draftKey = null;
      if (spec.kind === "number" && raw.trim() === "") return;
      this.#emit(spec.key, coerce(raw), "commit");
    });
    return input;
  }

  #numberEditor(spec: NumberPropertySpec): Input {
    const input = new Input({ bare: true })
      .type("number")
      .numericBounds({ min: spec.min, max: spec.max, step: spec.step })
      .w(NUMBER_WIDTH);
    return this.#liveEditor(spec, input);
  }

  /** A swatch that opens the toolkit's own picker. Unlike the text-shaped
   *  editors it does not go through `#liveEditor`: its value never round-trips
   *  as free text, and it has a third phase the others cannot produce. */
  #colorEditor(spec: ColorPropertySpec): ColorPicker | readonly Widget[] {
    const picker = new ColorPicker().w(COLOR_WIDTH).h(COLOR_HEIGHT);
    picker.own(
      effect(() => {
        const value = this.#shown(spec.key);
        const unset = value === undefined || value === "";
        // Only re-seed the swatch while the popover is closed; a values push
        // mid-gesture is this row's own preview coming back around.
        if (!picker.isOpen()) picker.value(unset ? "#000000" : String(value));
        if (spec.unset !== undefined) picker.opacity(unset ? 0.35 : 1);
      }),
    );
    picker.onChange((change) => this.#emit(spec.key, change.value, change.phase));
    if (spec.unset === undefined) return picker;
    const clear = new GhostButton(spec.unset)
      .size(12)
      .padX(6)
      .padY(1)
      .minW(0)
      .onClick(() => this.#emit(spec.key, "", "commit"));
    return [new Box().flexRow().items("center").gap(4).children([picker, clear])];
  }

  /** A path is free text (type it, or clear it) plus the caller's picker. */
  #pathEditor(spec: PathPropertySpec): Input | readonly Widget[] {
    const input = this.#liveEditor(spec, new Input({ bare: true }).w(NUMBER_WIDTH * 2 - 26));
    const pick = this.#pickPath;
    if (!pick) return input;
    const browse = moreButton()
      .tooltip("Browse")
      .ariaLabel(`Choose ${spec.label}`)
      .onClick(() => {
        void pick(spec.key, String(this.#shown(spec.key) ?? "")).then((path) => {
          if (path !== null) this.#emit(spec.key, path, "commit");
        });
      });
    return [new Box().flexRow().items("center").gap(4).children([input, browse])];
  }

  #fontEditor(spec: FontPropertySpec): readonly Widget[] {
    return this.#popoverRow(
      spec,
      (value) => describePropertyFont(parsePropertyFont(value), spec.families),
      (start, preview) => fontPanel(spec, parsePropertyFont(start), preview),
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
        area.onInput((raw) => preview(raw));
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
    const summary = new Span().opacity(0.85).ellipsis().minW(0).grow();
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
      const ok = new Button("OK").onClick(() => finish("commit"));
      const cancel = new Button("Cancel").onClick(() => finish("cancel"));
      // The colour picker's popover face, so every editor popover matches.
      const body = new Box()
        .flexCol()
        .gap(8)
        .p(8)
        .border(accentColor(0.55))
        .bg(windowColor())
        .shadow(accentColor(0.2), 2, 2, 0)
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
            anchorId: open.id,
            placement: "bottom-end",
            band: "menu",
            // Escape and a click away land here: abandon, unless OK already
            // settled it. `current` differs from `start` only if previews ran.
            onDismiss: () => {
              if (!settled && current !== start) finish("cancel");
              settled = true;
              close = null;
            },
          },
          open.requireEnvironment(),
        );
        close = () => handle.close();
        built.focus();
      });
    });
    return [new Box().flexRow().items("center").gap(4).minW(0).children([summary, open])];
  }

  #enumEditor(spec: EnumPropertySpec): Select {
    const select = new Select(spec.options).minW(SELECT_MIN_WIDTH);
    select.own(
      effect(() => {
        const value = this.#shown(spec.key);
        select.value(value === undefined ? "" : String(value));
      }),
    );
    select.onChange((value) => this.#emit(spec.key, value, "commit"));
    return select;
  }
}

/** The "…" affordance of the font, list and path rows — an icon, never a
 *  text glyph. */
function moreButton(): GhostButton {
  return new GhostButton()
    .padX(4)
    .padY(1)
    .minW(0)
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
  family.onChange((value) => report({ family: value }));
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
    box.onChange((checked) => report({ [key]: checked }));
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

function isTextControl(widget: Widget): widget is TextControl {
  return typeof (widget as TextControl).editValue === "function";
}
