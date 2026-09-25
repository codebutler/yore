// Wrench's run-time object model as Help and the code editor read it —
// derived from the binding descriptors (model/*.ts, each control's class),
// the same ones the prelude emits and the runtime dispatches. Pure,
// bun-tested, no DOM/VFS at load.
//
// One page per class a program names: the Form, every control type, Menu,
// and the library (the Event family, Program, Printer, PrintDocument,
// Screen, Color, Align). A page lists every member — inherited ones too,
// since a page is the whole class a program uses — and, for a form, a
// control or a menu item, its events as the handlers they are written as
// (`button1_Click(e)`).

import type { ClassDesc } from "../wren/bindings/define.ts";
import { bindingObjectModel } from "../wren/bindings/model.ts";
import type {
  ObjectModelClass,
  ObjectModelMember,
} from "../../sdk/system/scripting/internal/object-model-doc.ts";
import { FORM_OBJECT } from "./code-model.ts";
import { CONTROL_TYPES, controlType } from "./controls/registry.ts";
import { eventSpecs } from "./controls/types.ts";
import { nameStem } from "./form-model.ts";
import { DragEvent, Event, KeyEvent, MouseEvent } from "./model/events.ts";
import { Form } from "./model/form.ts";
import { Align, Color, Program, Screen } from "./model/library.ts";
import { Menu } from "./model/menu.ts";
import { PrintDocument, Printer } from "./model/printer.ts";

export type ModelClass = ObjectModelClass;
export type ModelMember = ObjectModelMember;

/** A class's events as the handlers `owner`'s form declares for them.
 *  `params` overrides the stubs' (a menu item's Click takes `e`: its sender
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

export function formClass(): ModelClass {
  return bindingObjectModel(Form, { group: "form", events: handlerRows(Form, FORM_OBJECT) });
}

/** A control type's page, for a control named `name` (its type's first
 *  name, `text1`, when none). */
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

/** The library classes, in Help's order. */
const LIBRARY = [
  Event,
  KeyEvent,
  MouseEvent,
  Program,
  Printer,
  PrintDocument,
  Screen,
  Color,
  Align,
  DragEvent,
];

export function libraryClasses(): ModelClass[] {
  return LIBRARY.map((desc) => bindingObjectModel(desc, { group: "library" }));
}

/** Form, every control type, Menu, then the library — the classes Help's
 *  Wrench object model documents. */
export function wrenchClasses(): ModelClass[] {
  return [
    formClass(),
    ...CONTROL_TYPES.map((t) => controlClass(t.type)),
    menuClass(),
    ...libraryClasses(),
  ];
}
