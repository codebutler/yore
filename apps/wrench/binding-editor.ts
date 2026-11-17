import {
  Box,
  Text,
  Select,
  Checkbox,
  CodeEditor,
  computed,
  signal,
  effect,
  foregroundColor as fg,
  type ReadSignal,
  type SelectEntry,
} from "../../sdk/gui/toolkit.ts";
import {
  bindingChildren,
  defaultSource,
  selectedBinding,
  settleSource,
  transformedBinding,
  type BindingContext,
  type BindingSource,
} from "./binding-selector.ts";

/** How many levels below the object the picker shows (Property, then Field…). */
const LEVELS = 4;

/** The right-click entries that open a row's binding editor. An unbound
 *  row offers Bind to… (the picker, by clicking) before Set Expression…
 *  (code); a bound row offers Edit Expression…, its formula as written. */
export function bindingMenuEntries(
  bound: boolean,
): readonly { readonly label: string; readonly icon: string; readonly preferCustom: boolean }[] {
  return bound
    ? [{ label: "Edit Expression…", icon: "script", preferCustom: true }]
    : [
        { label: "Bind to…", icon: "link", preferCustom: false },
        { label: "Set Expression…", icon: "script", preferCustom: true },
      ];
}

/** The picker and custom expression edit the same persisted Wren formula. */
export function buildBindingEditor(opts: {
  readonly initial: string;
  readonly sources: readonly BindingSource[];
  /** The row's scope and expectation: steps below the first level, and the
   *  default an object pick takes. Absent: one level, every source fits. */
  readonly context?: BindingContext;
  readonly customEditor: CodeEditor;
  readonly preferCustom?: boolean;
  /** The row can be two-way: a Link checkbox shows. */
  readonly linkable?: boolean;
  /** The formula is a cell a row can write to (the custom expression's
   *  certain type is a Signal). Absent: the picked source says. */
  readonly cell?: ReadSignal<boolean>;
  /** Link starts checked (a binding saved two-way). */
  readonly twoWay?: boolean;
  onFormula(formula: string): void;
  submit(this: void): void;
}) {
  const ctx = opts.context;
  const cellRow = ctx?.expected?.kind === "cell";
  const picked = selectedBinding(opts.initial, opts.sources, ctx);
  const mode = signal(
    opts.preferCustom ? "custom" : picked || !opts.initial.trim() ? "source" : "custom",
  );
  /** The picked source, at any level. */
  const source = signal<BindingSource | null>(picked?.source ?? null);
  const object = signal(picked?.source.object ?? "");
  const transform = signal(picked?.transform ?? "");
  const transformOn = signal(!!picked?.transform && !cellRow);

  // A level's sources are computed once per parent (a step resolves types).
  const childCache = new Map<string, readonly BindingSource[]>();
  const children = (parent: BindingSource): readonly BindingSource[] => {
    if (!parent.drill || !ctx) return [];
    let level = childCache.get(parent.expression);
    if (!level) childCache.set(parent.expression, (level = bindingChildren(parent, ctx)));
    return level;
  };
  /** The object itself, when it is a source (a Store, a Signal, the item). */
  const itselfOf = (name: string) =>
    opts.sources.find((s) => s.object === name && s.path.length === 0) ?? null;
  /** The sources from the first level down to `s`. */
  const chainOf = (s: BindingSource | null): BindingSource[] => {
    if (!s || !s.path.length) return [];
    const out: BindingSource[] = [];
    let level: readonly BindingSource[] = opts.sources.filter(
      (x) => x.object === s.object && x.path.length === 1,
    );
    for (let depth = 1; depth <= s.path.length; depth++) {
      const step = level.find(
        (x) => x.path.length === depth && x.path[depth - 1] === s.path[depth - 1],
      );
      if (!step) break;
      out.push(step);
      level = children(step);
    }
    return out;
  };
  /** What a pick of `s` binds: `s` when it fits, else the fit under it. */
  /** What a pick of `s` binds: the selector's walk (an object's pick
   *  takes the same one), or `s` itself when nothing under it fits. */
  const settle = (s: BindingSource): BindingSource => (ctx && settleSource(s, ctx, children)) || s;
  const pickObject = (name: string): BindingSource | null => {
    if (!name) return null;
    if (ctx) return defaultSource(opts.sources, name, ctx);
    return opts.sources.find((s) => s.object === name && s.fits) ?? null;
  };

  const chain = computed(() => chainOf(source.get()));
  const formula = computed(() => {
    const selected = source.get();
    return selected ? transformedBinding(selected, transformOn.get() ? transform.get() : "") : "";
  });
  const custom = signal(opts.initial);
  opts.customEditor.onChange((text) => {
    custom.set(text);
  });
  const expression = computed(() => (mode.get() === "source" ? formula.get() : custom.get()));
  /** A source as a choice: dimmed when it does not fit, a chevron when a
   *  fit is a level below it (not on the level's own value, `itself`). */
  const option = (s: BindingSource, label = s.property, itself = false): SelectEntry => ({
    value: s.expression,
    label,
    ...(s.drill && s.leads && !itself ? { trailingIcon: "chevron-right" } : {}),
    ...(!s.fits && (itself || !s.leads) ? { muted: true } : {}),
  });
  const objects = [...new Set(opts.sources.map((s) => s.object))];
  const objectPicker = new Select()
    .ariaLabel("Source object")
    .entries([
      { value: "", label: "Choose an object…" },
      ...objects.map((name) => {
        const fits = opts.sources.some((s) => s.object === name && (s.fits || s.leads));
        return { value: name, label: name, ...(fits ? {} : { muted: true }) };
      }),
    ])
    .bindValue(object)
    .onChange((name) => {
      object.set(name);
      source.set(pickObject(name));
    });
  /** Level `depth` (1: Property, below it Field): the sources one step
   *  under the pick above it, its own value first when that is a source. */
  const levelPicker = (depth: number) => {
    // The source this level steps under: the object itself, or the pick above.
    const parent = computed((): BindingSource | null =>
      depth === 1 ? itselfOf(object.get()) : (chain.get()[depth - 2] ?? null),
    );
    const choices = computed((): readonly BindingSource[] => {
      if (depth === 1)
        return opts.sources.filter((s) => s.object === object.get() && s.path.length === 1);
      const above = parent.get();
      return above ? children(above) : [];
    });
    const label = depth === 1 ? "Property" : "Field";
    const select = new Select()
      .ariaLabel(label)
      .bindEntries(
        computed((): SelectEntry[] => {
          const own = parent.get();
          const rest = choices.get().map((s) => option(s));
          if (depth > 1) return own ? [option(own, "(itself)", true), ...rest] : rest;
          return [
            { value: "", label: "Choose a property…" },
            ...(own ? [option(own, own.property, true)] : []),
            ...rest,
          ];
        }),
      )
      .bindValue(
        computed(() => {
          const own = parent.get();
          const at = chain.get()[depth - 1]?.expression;
          if (at) return at;
          return own && (depth > 1 || source.get() === own) ? own.expression : "";
        }),
      )
      .bindEnabled(computed(() => !!object.get()))
      .onChange((value) => {
        const own = parent.get();
        if (own && value === own.expression) {
          source.set(own);
          return;
        }
        const next = choices.get().find((s) => s.expression === value);
        source.set(next ? settle(next) : null);
      });
    const shown = computed(() => {
      if (!object.get()) return depth === 1;
      if (depth === 1) return true;
      const above = chain.get()[depth - 2];
      return !!above?.drill;
    });
    return new Box()
      .flexCol()
      .gap(6)
      .bindVisible(shown)
      .children([new Text(label), select]);
  };
  const transformEditor = new CodeEditor()
    .language("wren")
    .commandLine()
    .ariaLabel("Transform expression")
    .placeholder('For example: value * 2 or "%(value) items"')
    .doc(transform.get())
    .minH(28)
    .onChange((text) => {
      transform.set(text);
    })
    .onSubmit(opts.submit);
  const canWriteBack = computed(
    () => mode.get() === "custom" || (!transformOn.get() && source.get()?.writable === true),
  );
  const isCell = computed(() =>
    opts.cell ? opts.cell.get() : mode.get() === "source" && source.get()?.writable === true,
  );
  const canLink = computed(() => opts.linkable === true && canWriteBack.get() && isCell.get());
  const linkOn = signal(opts.twoWay ?? false);
  const linkBox = new Checkbox("Link (two-way)")
    .ariaLabel("Link (two-way)")
    .tooltip("Two-way: the row writes back to the cell")
    .bindChecked(computed(() => linkOn.get() && canLink.get()))
    .bindEnabled(canLink)
    .onChange((on) => {
      linkOn.set(on);
    });
  const root = new Box()
    .flexCol()
    .gap(6)
    .minW(0)
    .children([
      new Select()
        .ariaLabel("Binding mode")
        .entries([
          { value: "source", label: "Source and transform" },
          { value: "custom", label: "Custom expression" },
        ])
        .bindValue(mode)
        .onChange((next) => {
          if (next === "custom" && source.get()) {
            custom.set(formula.get());
            opts.customEditor.doc(custom.get());
          } else {
            const parsed = selectedBinding(custom.get(), opts.sources, ctx);
            if (parsed) {
              object.set(parsed.source.object);
              source.set(parsed.source);
              transform.set(parsed.transform);
              transformOn.set(!!parsed.transform && !cellRow);
              transformEditor.doc(parsed.transform);
            }
          }
          mode.set(next);
        }),
      new Box()
        .flexCol()
        .gap(6)
        .bindVisible(computed(() => mode.get() === "source"))
        .children([
          new Text("Source object"),
          objectPicker,
          ...Array.from({ length: LEVELS }, (_, i) => levelPicker(i + 1)),
          // A row that writes back takes the cell itself: no transform.
          new Checkbox("Transform value")
            .ariaLabel("Transform value")
            .hidden(cellRow)
            .bindChecked(transformOn)
            .onChange((on) => {
              transformOn.set(on);
            }),
          new Box()
            .flexCol()
            .gap(4)
            .bindVisible(transformOn)
            .children([
              new Text("Use value for the source’s current value. Transforms are one-way.")
                .size(12)
                .foreground(fg(0.65)),
              transformEditor,
            ]),
        ]),
      new Box()
        .flexCol()
        .bindVisible(computed(() => mode.get() === "custom"))
        .child(opts.customEditor),
      ...(opts.linkable ? [linkBox] : []),
    ]);
  root.own(
    effect(() => {
      opts.onFormula(expression.get());
    }),
  );
  return {
    root,
    expression,
    canWriteBack,
    /** Two-way as saved: Link checked and possible. */
    twoWay: computed(() => linkOn.get() && canLink.get()),
    ready: computed(
      () =>
        !!expression.get().trim() &&
        (mode.get() === "custom" || !transformOn.get() || !!transform.get().trim()),
    ),
    focus() {
      if (mode.get() === "custom") opts.customEditor.focus();
      else objectPicker.focus();
    },
  };
}
