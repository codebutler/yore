// Wrench's run-time object model as Help and the code editor read it —
// derived from each control's generated class and Menu's. Pure, bun-tested,
// no DOM/VFS at load.
//
// One page per class a program names: every control type and Menu (their
// events' samples, the form and the library are the API Reference's). A
// page lists every member — inherited ones too,
// since a page is the whole class a program uses — and, for a form, a
// control or a menu item, its events as the handlers they are written as
// (`button1_Click(e)`).

import type { ClassDesc } from "../bindings/define.ts";
import { bindingObjectModel } from "../bindings/model.ts";
import type {
  ObjectModelClass,
  ObjectModelMember,
} from "../../system/scripting/internal/object-model-doc.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { eventSpecs } from "./controls/types.ts";
import { nameStem } from "./form-model.ts";
import { Menu } from "../generated/gui/toolkit/Menu.ts";

export type ModelClass = ObjectModelClass;
export type ModelMember = ObjectModelMember;

/** A class's events as the handlers `owner`'s form declares for them.
 *  `params` overrides the stubs' (a menu item's Click takes `e`: its source
 *  is how one handler serves several items). */
function handlerRows(
  desc: ClassDesc,
  owner: string,
  params?: readonly string[],
): ObjectModelMember[] {
  return eventSpecs(desc).map((e) => ({
    name: e.name,
    kind: "event",
    signature: `${owner}_${e.name}(${(params ?? e.params).join(", ")})`,
    description: e.description,
  }));
}

/** A control type's page, for a control named `name` (its type's first
 *  name, `input1`, when none). */
export function controlClass(type: string, name?: string): ModelClass {
  const kind = controlType(type);
  const owner = name ?? nameStem(type) + "1";
  // `text1_<Event>` would read as a tag in Help's markdown: name two.
  const handlers = eventSpecs(kind.desc)
    .slice(0, 2)
    .map((e) => `${owner}_${e.name}`);
  return bindingObjectModel(kind.desc, {
    group: "control",
    ...(name ? { name } : {}),
    description: handlers.length
      ? `${kind.desc.description} Its handlers are named for it and the event (${handlers.join(", ")} for a control named ${owner}).`
      : kind.desc.description,
    events: handlerRows(kind.desc, owner),
  });
}

export function menuClass(): ModelClass {
  return bindingObjectModel(Menu, { group: "menu", events: handlerRows(Menu, "FileOpen", ["e"]) });
}

/** Every control type, then Menu — the classes Help's Wrench object model
 *  documents (the form is gui/form's Form, in the API Reference). */
export function wrenchClasses(): ModelClass[] {
  return [...CONTROL_TYPES.map((t) => controlClass(t.type)), menuClass()];
}
