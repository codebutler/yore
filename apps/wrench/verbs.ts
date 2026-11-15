// Wrench's scripting verbs over one project (F12.3) — headless, bun-tested.
//
// There is no Add-In Manager: an add-in is any droplet, Scribe script, folder
// action or made app that tells Wrench what to do through the system's
// scripting verbs (`import "apps" for Wrench`, then `Wrench.addControl({…})`).
// index.ts finds the project (the frontmost Wrench window) and calls these;
// each edit is the same funnel a person's edit goes through — the same
// checks, one named undo step — so an add-in's work shows in History and
// undoes like anything else.

import { itemAt } from "../../sdk/std/array.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import type { ControlRegistry } from "../../sdk/wren/runtime/controls/registry.ts";
import type { ProjectStore } from "./project-store.ts";
import type { WrenchStore } from "./store.ts";

const bad = (message: string) => new YoreError(message, "BAD_ARGS");

function editable(project: ProjectStore): void {
  if (project.readOnly.get()) throw new YoreError("This project cannot be edited here.", "BUSY");
  if (project.running.get())
    throw new YoreError("The program is running. End it to edit the project.", "BUSY");
}

/** The form a verb names (by its class name), or the one the designer is
 *  showing. */
export function formNamed(
  project: ProjectStore,
  name?: string,
): { id: string; store: WrenchStore } {
  const forms = project.forms.get();
  if (name) {
    const found = forms.find((f) => f.store.formName.get() === name);
    if (found) return found;
    const names = forms.map((f) => f.store.formName.get());
    throw bad(
      `The project has no form ${name}.${names.length ? ` Its forms are ${names.join(", ")}.` : ""}`,
    );
  }
  const active = forms.find((f) => f.id === project.activeForm.get()) ?? itemAt(forms, 0);
  if (!active) throw bad("The project has no form.");
  return active;
}

/** A control type the project can use, by its class name, any case
 *  (`Button`, `listbox`). */
export function controlTypeNamed(types: ControlRegistry, type: string): string {
  const found = types.find(type);
  if (!found)
    throw bad(
      `There is no control type ${type}. Some are ${types
        .all()
        .slice(0, 8)
        .map((c) => c.type)
        .join(", ")}.`,
    );
  return found.type;
}

/** `Wrench.addControl({type, name?, form?})`: a control below the form's
 *  others; its name. */
export function addControl(
  project: ProjectStore,
  args: { type: string; name?: string; form?: string },
): string {
  editable(project);
  const form = formNamed(project, args.form);
  const added = form.store.addControlBelow(
    controlTypeNamed(project.controls.get(), args.type),
    args.name || undefined,
  );
  if ("error" in added) throw bad(added.error);
  return added.name;
}

/** `Wrench.setProperty({object?, property, value, form?})`: one property of
 *  a control (by name) or of the form (no object, or the form's name). */
export function setProperty(
  project: ProjectStore,
  args: { object?: string; property: string; value: unknown; form?: string },
): void {
  editable(project);
  const form = formNamed(project, args.form);
  const doc = form.store.doc.get();
  let id = "";
  if (args.object && args.object !== doc.form.name) {
    const control = doc.controls.find((c) => c.name === args.object);
    if (!control) throw bad(`${doc.form.name} has no control ${args.object}.`);
    id = control.id;
  }
  const value = args.value;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
    throw bad(`A property's value is text, a number or true/false (got ${JSON.stringify(value)}).`);
  const refused = form.store.setObjectProperty(id, args.property, value);
  if (refused) throw bad(refused);
}

/** `Wrench.insertCode({code, into?, line?})`: put lines of code into a form's
 *  or module's code, before `line` (1-based) or at the end; returns the line
 *  the code starts at. `into` names a form or module (default: the form the
 *  designer is showing). */
export function insertCode(
  project: ProjectStore,
  args: { code: string; into?: string; line?: number },
): number {
  editable(project);
  const module = args.into ? project.modules.get().find((m) => m.name === args.into) : undefined;
  const target = module
    ? { kind: "module" as const, module }
    : { kind: "form" as const, form: formNamed(project, args.into) };
  const current = target.kind === "module" ? target.module.code : target.form.store.code.get();
  const lines = current.split("\n");
  // A file that ends in a newline has an empty last "line": insert before it.
  const end = lines.length - (lines[lines.length - 1] === "" ? 1 : 0);
  const at = args.line === undefined ? end : Math.max(0, Math.min(end, Math.floor(args.line) - 1));
  const insert = args.code.replace(/\n$/, "").split("\n");
  const next = [...lines.slice(0, at), ...insert, ...lines.slice(at)].join("\n");
  if (target.kind === "module") project.setModuleCode(target.module.id, next);
  else target.form.store.setCode(next);
  return at + 1;
}
