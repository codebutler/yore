// The current form's bindings, including formulas with no drawable source.
import {
  Box,
  Text,
  ListView,
  Icon,
  computed,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import type { ReadSignal } from "../../sdk/std/signal.ts";
import type { WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { trayKind } from "../../sdk/wren/runtime/tray-model.ts";
import { formFormulaUnits, parseFormulaUnit } from "./formula-units.ts";

export interface BindingRow {
  readonly id: string;
  readonly objectId: string;
  readonly key: string;
  readonly target: string;
  readonly formula: string;
  readonly twoWay: boolean;
}

/** A tray item's expression rows (a Signal's Value) are initialization,
 *  not bindings. Computeds and
 *  table expressions are included even when they have no source cord. */
export function formBindingRows(formId: string, doc: WindowDoc): BindingRow[] {
  return formFormulaUnits(formId, doc).flatMap((unit) => {
    const ref = parseFormulaUnit(unit.id);
    if (!ref) throw new TypeError(`Invalid form formula unit: ${unit.id}`);
    const control = doc.controls.find((c) => c.id === ref.objectId);
    const component = doc.tray?.find((t) => t.id === ref.objectId);
    const row = component ? trayKind(component.kind)?.rows.find((r) => r.key === ref.key) : null;
    if (row?.role === "expression") return [];
    return [
      {
        id: unit.id,
        objectId: ref.objectId,
        key: ref.key,
        target: unit.label.slice(`${doc.form.name} ▸ `.length),
        formula: unit.source,
        twoWay: control?.binds?.[ref.key]?.twoWay === true,
      },
    ];
  });
}

export function buildBindingsPanel(opts: {
  readonly formId: ReadSignal<string>;
  readonly doc: ReadSignal<WindowDoc>;
  readonly hasForms: ReadSignal<boolean>;
  reveal(row: BindingRow): void;
}): Box {
  const rows = computed(() =>
    opts.hasForms.get() ? formBindingRows(opts.formId.get(), opts.doc.get()) : [],
  );
  const list = new ListView<string>()
    .noBorder()
    .ariaLabel("Window bindings")
    .grow()
    .minH(0)
    .scrollY()
    .bindRows(
      computed(() =>
        rows.get().map((row) => ({
          id: row.id,
          label: `${row.target} ${row.twoWay ? "↔" : "←"} ${row.formula || "(empty)"}`,
          leading: new Icon("link"),
        })),
      ),
    );
  const reveal = (id: string | number) => {
    if (typeof id !== "string") return;
    const row = rows.get().find((r) => r.id === id);
    if (row) opts.reveal(row);
  };
  list.onChange(reveal).onItemDoubleClick(reveal);
  return new Box()
    .flexCol()
    .grow()
    .minH(0)
    .children([
      new Text()
        .size(12)
        .foreground(fg(0.7))
        .padX(6)
        .padY(4)
        .flexNone()
        .bindText(
          computed(() => {
            if (!opts.hasForms.get()) return "No windows.";
            const count = rows.get().length;
            return count
              ? `${opts.doc.get().form.name} · ${String(count)} ${count === 1 ? "binding" : "bindings"}`
              : `${opts.doc.get().form.name} · No bindings.`;
          }),
        ),
      list,
    ]);
}
