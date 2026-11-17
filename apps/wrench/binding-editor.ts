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
} from "../../sdk/gui/toolkit.ts";
import { selectedBinding, transformedBinding, type BindingSource } from "./binding-selector.ts";

/** The picker and custom expression edit the same persisted Wren formula. */
export function buildBindingEditor(opts: {
  readonly initial: string;
  readonly sources: readonly BindingSource[];
  readonly customEditor: CodeEditor;
  readonly preferCustom?: boolean;
  onFormula(formula: string): void;
  submit(this: void): void;
}) {
  const picked = selectedBinding(opts.initial, opts.sources);
  const mode = signal(
    opts.preferCustom ? "custom" : picked || !opts.initial.trim() ? "source" : "custom",
  );
  const sourceId = signal(picked?.source.expression ?? "");
  const object = signal(picked?.source.object ?? "");
  const transform = signal(picked?.transform ?? "");
  const transformOn = signal(!!picked?.transform);
  const source = computed(() => opts.sources.find((s) => s.expression === sourceId.get()) ?? null);
  const formula = computed(() => {
    const selected = source.get();
    return selected ? transformedBinding(selected, transformOn.get() ? transform.get() : "") : "";
  });
  const custom = signal(opts.initial);
  opts.customEditor.onChange((text) => {
    custom.set(text);
  });
  const expression = computed(() => (mode.get() === "source" ? formula.get() : custom.get()));
  const objectPicker = new Select()
    .ariaLabel("Source object")
    .entries([
      { value: "", label: "Choose an object…" },
      ...[...new Set(opts.sources.map((s) => s.object))].map((name) => ({
        value: name,
        label: name,
      })),
    ])
    .bindValue(object)
    .onChange((name) => {
      object.set(name);
      sourceId.set(opts.sources.find((s) => s.object === name)?.expression ?? "");
    });
  const propertyPicker = new Select()
    .ariaLabel("Source property")
    .bindEntries(
      computed(() => [
        { value: "", label: "Choose a property…" },
        ...opts.sources
          .filter((s) => s.object === object.get())
          .map((s) => ({ value: s.expression, label: s.property })),
      ]),
    )
    .bindValue(sourceId)
    .bindEnabled(computed(() => !!object.get()))
    .onChange((value) => {
      sourceId.set(value);
    });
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
            const parsed = selectedBinding(custom.get(), opts.sources);
            if (parsed) {
              object.set(parsed.source.object);
              sourceId.set(parsed.source.expression);
              transform.set(parsed.transform);
              transformOn.set(!!parsed.transform);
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
          new Text("Property"),
          propertyPicker,
          new Checkbox("Transform value")
            .ariaLabel("Transform value")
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
    ]);
  root.own(
    effect(() => {
      opts.onFormula(expression.get());
    }),
  );
  return {
    root,
    expression,
    canWriteBack: computed(
      () => mode.get() === "custom" || (!transformOn.get() && source.get()?.writable === true),
    ),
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
