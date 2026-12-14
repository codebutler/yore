// A UserControl's public face as its Properties rows edit it (F15.3), pure:
// its Exposed list (`color = score.foreground`, one per line: a name for one
// of its controls' properties) and its Raises list (`Changed(value: num)`).
// The rows read and write their text; the model keeps the controls by id.

import {
  CLASS_NAME_RE,
  HANDLER_RE,
  type WindowDoc,
  type ExposedProp,
  type RaisedEvent,
  type UserControlSlot,
} from "./form-model.ts";
import { controlShape } from "./controls/registry.ts";
import { containerNames } from "./controls/catalog.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { flowOfControl } from "./form-model.ts";
import { formatParams, parseParams } from "./params.ts";
import type { ControlRegistry } from "./controls/registry.ts";
import { codeProperties } from "./controls/code-properties.ts";

/** The names a forwarded property may not take: the ones every placed
 *  control already has in Properties (its placement). */
const PLACEMENT_NAMES = new Set([
  "name",
  "left",
  "top",
  "width",
  "height",
  "widthSizing",
  "heightSizing",
  "colSpan",
  "tabIndex",
  "visible",
  "enabled",
]);

/** The Exposed row's text: `name = control.property` per line (a control
 *  that is gone shows its id). */
export function formatExposed(doc: WindowDoc): string {
  return (doc.form.exposed ?? [])
    .map((e) => {
      const control = doc.controls.find((c) => c.id === e.control);
      return `${e.name} = ${control?.name ?? e.control}.${e.prop}`;
    })
    .join("\n");
}

/** The Slots row's text: `name = container` per line (a container that is
 *  gone shows its id). */
export function formatSlots(doc: WindowDoc): string {
  return (doc.form.slots ?? [])
    .map((x) => `${x.name} = ${doc.controls.find((c) => c.id === x.control)?.name ?? x.control}`)
    .join("\n");
}

/** Two of the containers that take placed controls themselves (marked
 *  `@wren-container`, no slots, no flow), as a slot's error suggests them. */
const SLOT_CONTAINERS = containerNames(DESIGNER_CONTROLS, { placedItself: true })
  .slice(0, 2)
  .map((name) => `a ${name}`)
  .join(" or ");

/** The Slots list `text` says, or why it cannot be: each line names one of
 *  the UserControl's own containers that takes placed controls itself (not
 *  one with panes of its own, nor one laid out in a row or column). */
export function parseSlots(doc: WindowDoc, text: string): UserControlSlot[] | string {
  const out: UserControlSlot[] = [];
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(line);
    if (!m) return `"${line}" is not name = container (like body = frame1).`;
    const [, name, controlName] = m as unknown as [string, string, string];
    if (out.some((x) => x.name === name)) return `${name} is a slot twice.`;
    const control = doc.controls.find((c) => c.name === controlName);
    if (!control) return `${doc.form.name} has no control named ${controlName}.`;
    const shape = controlShape(control.type);
    if (!shape.container || shape.slots.length || shape.slotList || flowOfControl(control))
      return `${controlName} (a ${control.type}) cannot be a slot: use a container that takes placed controls itself, like ${SLOT_CONTAINERS}.`;
    if (out.some((x) => x.control === control.id)) return `${controlName} is a slot twice.`;
    out.push({ name, control: control.id });
  }
  return out;
}

/** The Raises row's text: `Changed(value: num)` per line. */
export function formatRaises(doc: WindowDoc): string {
  return (doc.form.raises ?? [])
    .map((e) => (e.params.length ? `${e.name}(${formatParams(e.params)})` : e.name))
    .join("\n");
}

/** The Exposed list `text` says, or why it cannot be: each line names one of
 *  the UserControl's controls and one of that control's Properties rows. */
export function parseExposed(
  types: ControlRegistry,
  doc: WindowDoc,
  text: string,
): ExposedProp[] | string {
  const code = new Set(codeProperties(doc).rows.map((r) => r.key));
  const out: ExposedProp[] = [];
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const m =
      /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(
        line,
      );
    if (!m) return `"${line}" is not name = control.property (like color = score.foreground).`;
    const [, name, controlName, prop] = m as unknown as [string, string, string, string];
    if (!HANDLER_RE.test(name) || name.endsWith("_"))
      return `"${name}" is not a public name (one ending in _ is private).`;
    if (PLACEMENT_NAMES.has(name)) return `${name} is already a row of every placed control.`;
    if (code.has(name)) return `${name} is already a property its code declares.`;
    if (doc.controls.some((c) => c.name === name))
      return `${name} is the name of one of its controls; a form reaches it only through what it exposes.`;
    if (out.some((e) => e.name === name)) return `${name} is exposed twice.`;
    const control = doc.controls.find((c) => c.name === controlName);
    if (!control) return `${doc.form.name} has no control named ${controlName}.`;
    if (!types.has(control.type) || !types.type(control.type).props.some((p) => p.key === prop))
      return `${controlName} (a ${control.type}) has no property ${prop} in Properties.`;
    out.push({ name, control: control.id, prop });
  }
  return out;
}

/** The Raises list `text` says, or why it cannot be. */
export function parseRaises(text: string): RaisedEvent[] | string {
  const out: RaisedEvent[] = [];
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\((.*)\))?$/.exec(line);
    if (!m) return `"${line}" is not Event(field: type, …) (like Changed(value: num)).`;
    const [, name, fields = ""] = m as unknown as [string, string, string | undefined];
    if (!CLASS_NAME_RE.test(name))
      return `"${name}" is not an event name: start it with a capital (Changed).`;
    if (out.some((e) => e.name === name)) return `${name} is listed twice.`;
    const params = parseParams(fields);
    if (typeof params === "string") return `${name}: ${params}`;
    out.push({ name, params });
  }
  return out;
}
