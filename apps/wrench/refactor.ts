// Wrench's rename engine — headless, bun-tested (refactor.test.ts). One path
// for every rename in a project, wherever it starts: F2 in a Code tab, the
// designer's (Name) row, the Outline's and Project Explorer's F2, a command's
// Name. The Wren language service plans it (sdk/wren/language/
// symbols.ts: every reference across the forms and modules, handlers named
// after a control, `Forms.Book.names`, M2's naming rules); this file applies
// the plan:
//
//   - each file's edits land in that file's open code editor as one named
//     step ("Rename names → people"), or through the store when its tab is
//     closed;
//   - the designer follows: a control's, command's, popup's or the form's name,
//     a module's name, and shared-handler assignments of a renamed method;
//   - every piece is linked (sdk/lib/history/linked.ts), so ONE undo anywhere —
//     the Code tab, the designer, the History panel — restores all of it.
//
// In a YoreLink session each piece is this peer's own step in its file's
// shared history (collab-sync.ts), and the link undoes them together; the
// other peers receive the edits as ordinary changes.
//
// `localStorage["yore.wrench.renameDebug"]="1"` traces each rename as
// `[wrench-rename]` lines (and `yore.history.linkDebug` its undo).

import { parseSpecFormulaKey, specFormulaText } from "../../sdk/wren/runtime/spec-model.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";
import type { CodeEditorTextEdit } from "../../sdk/gui/toolkit.ts";
import {
  lastStepId,
  type LinkedMember,
  type LinkedSteps,
  type LinkableHistory,
} from "../../sdk/lib/history/linked.ts";
import type { WrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { Position, RenamePlan, SymbolInfo, TextEdit } from "../../sdk/wren/language/types.ts";
import { userControlEventClass } from "../../sdk/wren/runtime/controls/user-control.ts";
import { editorEdits } from "../../sdk/wren/language/edits.ts";
import { commandById, popupById } from "../../sdk/wren/runtime/command-model.ts";
import { parseFormulaUnit } from "./formula-units.ts";
import { trayRowText } from "../../sdk/wren/runtime/tray-model.ts";
import { trayItemById } from "../../sdk/wren/runtime/form-model.ts";
import { controlRef, parseControlRef } from "./language-provider.ts";
import type { ProjectStore, RenameEngine } from "./project-store.ts";
import { repointHandlers, type ModelRename } from "./store.ts";

function dbg(...args: unknown[]): void {
  if (readLocalStorage("yore.wrench.renameDebug") === "1")
    console.debug("[wrench-rename]", ...args);
}

/** A unit's open code editor, where its share of a rename lands. */
export interface RefactorEditor {
  /** Apply the edits as one step named `label`. */
  applyEdits(edits: readonly CodeEditorTextEdit[], label: string): void;
  /** The history the step lands in. */
  history(): LinkableHistory;
}

export interface WrenchRefactorOptions {
  readonly project: ProjectStore;
  readonly service: () => WrenLanguageService;
  readonly linked: LinkedSteps;
  /** The unit's open code editor, if its Code tab exists. */
  readonly editorOf?: (unit: string) => RefactorEditor | null;
}

export interface WrenchRefactor extends RenameEngine {
  /** The plan for renaming what is written at a place in a unit. */
  plan(unit: string, at: Position, name: string): RenamePlan;
  /** Apply a plan: every file, the designer, one linked step. A refusal, or
   *  null. */
  apply(plan: RenamePlan): string | null;
}

export function createWrenchRefactor(opts: WrenchRefactorOptions): WrenchRefactor {
  const { project } = opts;

  /** A formula unit's text: a control's bound row, or a tray item's
   *  Formula / Value (F16 § 12.1). */
  const formulaOf = (unit: string): string | null => {
    const ref = parseFormulaUnit(unit);
    const doc = ref ? project.storeOf(ref.formId)?.doc.get() : undefined;
    if (!ref || !doc) return null;
    const control = doc.controls.find((c) => c.id === ref.objectId);
    if (control) {
      // A formula a structured design property holds (a column's cell).
      if (parseSpecFormulaKey(ref.key))
        return specFormulaText(control.type, control.specs, ref.key);
      return control.binds?.[ref.key]?.formula ?? null;
    }
    const item = doc.tray?.find((t) => t.id === ref.objectId);
    return trayRowText(item, ref.key);
  };
  const codeOf = (unit: string): string =>
    formulaOf(unit) ??
    project.storeOf(unit)?.doc.get().code ??
    project.modules.get().find((m) => m.id === unit)?.code ??
    project.tests.get().find((t) => t.id === unit)?.code ??
    "";
  function writeCode(unit: string, code: string): void {
    const store = project.storeOf(unit);
    if (store) store.setCode(code);
    else if (project.tests.get().some((t) => t.id === unit)) project.setTestCode(unit, code);
    else project.setModuleCode(unit, code);
  }

  /** Every designed unit: the forms and the UserControls (F15). */
  const designed = () => [...project.forms.get(), ...project.userControls.get()];

  /** What the designer must follow for this symbol. */
  function designerHalf(
    symbol: SymbolInfo,
    name: string,
  ): { formId: string; change: ModelRename } | { moduleId: string } | null {
    if (symbol.definition?.kind === "provider") {
      const ref = parseControlRef(symbol.definition.ref);
      if (ref) return { formId: ref.formId, change: { objectId: ref.controlId, name } };
    }
    if (symbol.kind === "class") {
      const form = designed().find((f) => f.store.doc.get().form.name === symbol.name);
      if (form) return { formId: form.id, change: { objectId: "", name } };
      const mod = project.modules.get().find((m) => m.name === symbol.name);
      if (mod) return { moduleId: mod.id };
    }
    if (symbol.kind === "method" && symbol.owner) {
      const form = designed().find((f) => f.store.doc.get().form.name === symbol.owner);
      const doc = form?.store.doc.get();
      if (form && doc && repointHandlers(doc, symbol.name, name) !== doc)
        return { formId: form.id, change: { method: { from: symbol.name, to: name } } };
    }
    return null;
  }

  /** Run `write`, and say how to undo it: as the step it left in `history`,
   *  or — when it left none — by value. */
  function member(
    history: LinkableHistory | null,
    write: () => void,
    value: { get(): string; set(v: string): void; label: string },
    order: number,
  ): LinkedMember {
    const before = history ? lastStepId(history) : null;
    const was = value.get();
    write();
    const step = history ? lastStepId(history) : null;
    const fallback = { value, before: was, after: value.get(), label: value.label };
    // A closed tab (or a trimmed history) loses the step: then by value.
    if (history && step !== null && step !== before)
      return { history, stepId: step, order, fallback };
    return { ...fallback, order };
  }

  /** A UserControl renamed (F15.3): its event classes are named after it
   *  (`RatingChangedEvent`), so every use of them follows in the same plan. */
  function withEventClasses(plan: RenamePlan & { ok: true }): RenamePlan & { ok: true } {
    if (plan.symbol.kind !== "class") return plan;
    const unit = project.userControls
      .get()
      .find((u) => u.store.doc.get().form.name === plan.oldName);
    const raises = unit?.store.doc.get().form.raises ?? [];
    if (!raises.length) return plan;
    const extra = new Map<string, TextEdit[]>();
    for (const e of raises) {
      const from = userControlEventClass(plan.oldName, e.name);
      const to = userControlEventClass(plan.newName, e.name);
      const found = opts.service().referencesOf({
        key: `ext:class:${from}`,
        name: from,
        kind: "class",
        fixed: null,
      });
      for (const r of found.references)
        extra.set(r.unit, [
          ...(extra.get(r.unit) ?? []),
          { start: r.start, end: r.end, line: r.line, col: r.col, endCol: r.endCol, text: to },
        ]);
    }
    if (!extra.size) return plan;
    const units = new Map(plan.units.map((u) => [u.unit, u]));
    for (const [id, edits] of extra) {
      const had = units.get(id);
      const before = had?.before ?? codeOf(id);
      const all = [...(had?.edits ?? []), ...edits].sort((a, b) => a.start - b.start);
      let after = before;
      for (const edit of [...all].reverse())
        after = after.slice(0, edit.start) + edit.text + after.slice(edit.end);
      units.set(id, {
        unit: id,
        label: had?.label ?? project.storeOf(id)?.doc.get().form.name ?? id,
        edits: all,
        before,
        after,
      });
    }
    return { ...plan, units: [...units.values()] };
  }

  function apply(given: RenamePlan): string | null {
    if (!given.ok) return given.error;
    const plan = withEventClasses(given);
    if (project.readOnly.get()) return "This copy is read-only until the host is back.";
    const designer = designerHalf(plan.symbol, plan.newName);
    if (designer && project.running.get())
      return `The program is running. End it to rename ${plan.oldName}.`;
    const members: LinkedMember[] = [];
    for (const u of plan.units) {
      // A formula rewritten (a control or chip renamed) is a step of its
      // form's store, linked with the rest.
      const formula = parseFormulaUnit(u.unit);
      if (formula) {
        const store = project.storeOf(formula.formId);
        if (!store) continue;
        const before = lastStepId(store.history);
        const refusal = store.setFormulaText(formula.objectId, formula.key, u.after, plan.label);
        if (refusal) return refusal;
        const step = lastStepId(store.history);
        if (step !== null && step !== before)
          members.push({ history: store.history, stepId: step, order: 1 });
        continue;
      }
      const value = {
        get: () => codeOf(u.unit),
        set: (code: string) => {
          writeCode(u.unit, code);
        },
        label: u.label,
      };
      const editor = opts.editorOf?.(u.unit) ?? null;
      if (editor) {
        const history = editor.history();
        members.push(
          member(
            history,
            () => {
              editor.applyEdits(editorEdits(u.edits), plan.label);
            },
            value,
            0,
          ),
        );
      } else {
        const history = project.storeOf(u.unit)?.history ?? null;
        members.push(
          member(
            history,
            () => {
              writeCode(u.unit, u.after);
            },
            value,
            0,
          ),
        );
      }
    }
    if (designer && "moduleId" in designer) {
      const id = designer.moduleId;
      const name = () => project.modules.get().find((m) => m.id === id)?.name ?? "";
      const refusal = project.applyModuleRename(id, plan.newName);
      if (refusal) return refusal;
      members.push({
        value: { get: name, set: (n) => void project.applyModuleRename(id, n) },
        before: plan.oldName,
        after: plan.newName,
        label: plan.oldName,
        order: 1,
      });
    } else if (designer) {
      const store = project.storeOf(designer.formId);
      if (store) {
        const before = lastStepId(store.history);
        const refusal = store.applyRename(designer.change, plan.label);
        if (refusal) return refusal;
        const step = lastStepId(store.history);
        if (step !== null && step !== before)
          members.push({ history: store.history, stepId: step, order: 1 });
      }
      // A UserControl renamed: the controls placing it follow, on every form.
      if (project.userControls.get().some((u) => u.id === designer.formId))
        for (const f of designed()) {
          const from = plan.oldName;
          if (!f.store.doc.get().controls.some((c) => c.type === from)) continue;
          const before = lastStepId(f.store.history);
          const refusal = f.store.applyRename({ retype: { from, to: plan.newName } }, plan.label);
          if (refusal) return refusal;
          const step = lastStepId(f.store.history);
          if (step !== null && step !== before)
            members.push({ history: f.store.history, stepId: step, order: 1 });
        }
    }
    // A rename that left no step in any history (a module renamed from the
    // Project Explorer, its references in closed files) is anchored in the
    // active form's history, so it is still one undo away.
    if (!members.some((m) => "history" in m)) {
      const anchor = project.active.get().history;
      const before = lastStepId(anchor);
      anchor.record(plan.label);
      const step = lastStepId(anchor);
      if (step !== null && step !== before)
        members.push({ history: anchor, stepId: step, order: 2 });
    }
    opts.linked.link(plan.label, members);
    dbg("apply", plan.label, {
      units: plan.units.map((u) => `${u.label}:${String(u.edits.length)}`),
      designer,
      members: members.map((m) => ("history" in m ? `step ${String(m.stepId)}` : m.label)),
    });
    return null;
  }

  function renameSymbol(symbol: SymbolInfo, name: string): string | null {
    if (name === symbol.name) return null;
    const plan = opts.service().renameSymbol(symbol, name);
    return apply(plan);
  }

  return {
    plan: (unit, at, name) => opts.service().rename(unit, at, name),
    apply,
    renameObject(formId, objectId, name) {
      const store = project.storeOf(formId);
      if (!store) return null;
      const doc = store.doc.get();
      if (objectId === "")
        return renameSymbol(
          { key: `class:${doc.form.name}`, name: doc.form.name, kind: "class", fixed: null },
          name,
        );
      const control = doc.controls.find((c) => c.id === objectId);
      const command = control ? null : commandById(doc, objectId);
      const popup = control || command ? undefined : popupById(doc, objectId);
      // A tray item is a member of the form like a control (F16 § 4).
      const tray = control || command || popup ? undefined : trayItemById(doc, objectId);
      const old = control?.name ?? command?.name ?? popup?.name ?? tray?.name;
      if (old === undefined) return null;
      const ref = controlRef(formId, objectId);
      return renameSymbol(
        {
          key: `provider:${ref}`,
          name: old,
          kind: "object",
          owner: doc.form.name,
          definition: { kind: "provider", ref },
          fixed: null,
        },
        name,
      );
    },
    renameModule(moduleId, name) {
      const mod = project.modules.get().find((m) => m.id === moduleId);
      if (!mod) return null;
      return renameSymbol(
        { key: `class:${mod.name}`, name: mod.name, kind: "class", fixed: null },
        name,
      );
    },
  };
}
