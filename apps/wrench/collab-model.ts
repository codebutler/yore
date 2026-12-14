// Wrench collaboration model — the project as one shared Y.Doc, and the pure
// rules for merging peers' edits. No DOM, no network: bun-tested with two
// in-process Y.Docs (collab-model.test.ts). The session (share.ts) wires it
// to YoreLink; the stores never see a Yjs type.
//
// Shape (top-level types):
//
//   info        Y.Map    name, description, defaultTarget, icon
//   formOrder   Y.Array  form ids, the Project Explorer's order
//   forms       Y.Map    form id → Y.Map {
//                  spec:     Y.Map   the form's own properties (FormSpec)
//                  controls: Y.Map   control id → Y.Map (one key per field;
//                                    props as "props:<key>")
//                  order:    Y.Array control ids, the z-order
//                  commands: Y.Map   command id → Y.Map (one key per
//                                    field; `parent` names its submenu's
//                                    owner, as a control's names its container)
//                  commandOrder: Y.Array command ids, siblings' order
//                  titleCommands: Y.Array the title list's entries
//                  toolbar:  Y.Map   { entries: Y.Array, labels }
//                  popups:   Y.Map   popup id → Y.Map { name, items: Y.Array }
//                  popupOrder: Y.Array popup ids
//                  (The title list, toolbar and popup items refer to commands
//                  BY ID — `id:<commandId>` — so a rename on one peer never
//                  races a reference another peer adds; separators and the
//                  toolbar's fillers are stored as written, and a name no
//                  command has is kept as written too.)
//                  code:     Y.Text  the form's Wren module }
//   moduleOrder Y.Array  module ids
//   modules     Y.Map    module id → Y.Map { name, code: Y.Text }
//   testOrder   Y.Array  test file ids
//   tests       Y.Map    test file id → Y.Map { name, code: Y.Text }, a
//                  module's shape
//   userControlOrder Y.Array  UserControl ids (F15). A UserControl is a
//                  form entry in `forms` like any other, with kind
//                  "usercontrol": its surface's spec, controls and code.
//   recordOrder Y.Array  Record ids (F16 § 3)
//   records     Y.Map    Record id → Y.Map { name, fields, rules } — fields
//                  and rules as JSON text (F16 decision 12: a Record is
//                  small and edited by one person at a time; the SAME
//                  Record changed by two peers at once is last-writer-wins)
//
// Every field is its own map key, so two peers changing DIFFERENT things
// merge — one moves button1 while the other sets its Text, both stick.
// The SAME field changed by two peers at once is last-writer-wins (Yjs picks
// one deterministically, every peer agrees). Code is character-merged text.
//
// Controls, the form's spec and commands are stored as their FILE records
// (form-model's controlRecord / formSpecRecord / commandRecord), which hold only
// what differs from the defaults: a value set back to its default deletes its
// key, and an absent key reads as the default. One trade-off follows: a
// control whose Text is still its name has no Text key, so renaming it writes
// the old name as an explicit Text — racing a peer's concurrent Text edit.
//
// Writes diff the last document known to be in the Y.Doc against the new one
// and touch only what changed. Code is written as token splices
// (text-diff.ts), so a rename rewrites whole identifiers and nothing between
// them. Reads go through form-model's parser, so a merged document is
// validated exactly like a file (a dangling `parent` drops, defaults fill in).

import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  applyTokenSplices,
  codeTokens,
  diffSequence,
  tokenSplices,
} from "../../sdk/net/yorelink/collab.ts";
import { renameFormClass } from "../../sdk/wren/runtime/code-model.ts";
import { parseRecordUnit, type RecordUnit } from "../../sdk/wren/runtime/record-model.ts";
import { trayItemRecord } from "../../sdk/wren/runtime/tray-model.ts";
import { builtinControlType } from "../../sdk/wren/runtime/controls/registry.ts";
import { nameKeys } from "../../sdk/wren/runtime/controls/types.ts";
import {
  absoluteRect,
  controlRecord,
  formCodeMembers,
  DEFAULT_FORM_TOOLBAR,
  formSpecRecord,
  commandRecord,
  parseFormRecord,
  type ControlSpec,
  type WindowDoc,
  type CommandSpec,
} from "../../sdk/wren/runtime/form-model.ts";
import {
  PROJECT_VERSION,
  STARTUP_MAIN,
  appSpecRecord,
  parseAppSpec,
  parseProjectResources,
  resolveDefaultTarget,
  sameAppSpec,
  type ModuleDoc,
  type ProjectDoc,
  type ProjectForm,
  type ProjectInfo,
} from "../../sdk/wren/runtime/project-model.ts";

// ── Origins ─────────────────────────────────────────────────────────────────
// Every transaction this peer writes names what it was. Only EDIT is a user
// step: a form's Y.UndoManager tracks it, so undo reverts the designer step
// (and the handler renames it carried) and nothing else.

/** A designer step on one form (its undo manager records it). */
export const ORIGIN_EDIT = "wrench:edit";
/** Code written by the store, not typed: a handler stub, Add Procedure. */
export const ORIGIN_CODE = "wrench:code";
/** Project changes (forms and modules added/removed/renamed, Project
 *  Properties): not undo steps, as they are not in a solo project. */
export const ORIGIN_PROJECT = "wrench:project";
/** A merge repair (see repairMerge). Never an undo step. */
export const ORIGIN_REPAIR = "wrench:repair";
/** The host's first copy of its project into the new Y.Doc. */
export const ORIGIN_SEED = "wrench:seed";

/** Transactions whose content the local store already holds. */
export const OWN_ORIGINS: ReadonlySet<unknown> = new Set([
  ORIGIN_EDIT,
  ORIGIN_CODE,
  ORIGIN_PROJECT,
  ORIGIN_REPAIR,
  ORIGIN_SEED,
]);

type Field = Y.Map<unknown>;

interface Roots {
  info: Y.Map<unknown>;
  formOrder: Y.Array<string>;
  forms: Y.Map<Field>;
  moduleOrder: Y.Array<string>;
  modules: Y.Map<Field>;
  testOrder: Y.Array<string>;
  tests: Y.Map<Field>;
  userControlOrder: Y.Array<string>;
  recordOrder: Y.Array<string>;
  records: Y.Map<Field>;
}

function roots(ydoc: Y.Doc): Roots {
  return {
    info: ydoc.getMap("info"),
    formOrder: ydoc.getArray<string>("formOrder"),
    forms: ydoc.getMap<Field>("windows"),
    moduleOrder: ydoc.getArray<string>("moduleOrder"),
    modules: ydoc.getMap<Field>("modules"),
    testOrder: ydoc.getArray<string>("testOrder"),
    tests: ydoc.getMap<Field>("tests"),
    userControlOrder: ydoc.getArray<string>("userControlOrder"),
    recordOrder: ydoc.getArray<string>("recordOrder"),
    records: ydoc.getMap<Field>("records"),
  };
}

/** One form's shared types (for its undo manager's scope). */
export interface FormTypes {
  readonly spec: Y.Map<unknown>;
  readonly controls: Y.Map<Field>;
  readonly order: Y.Array<string>;
  readonly code: Y.Text;
  /** The component tray (F16): item id → Y.Map (one key per field). */
  readonly tray: Y.Map<Field>;
  readonly trayOrder: Y.Array<string>;
  /** The form's commands (Plan 4). */
  readonly commands: Y.Map<Field>;
  readonly commandOrder: Y.Array<string>;
  /** The title list: command references (see REF_PREFIX). */
  readonly titleCommands: Y.Array<string>;
  /** The toolbar: `entries` (command references) and `labels`. */
  readonly toolbar: Y.Map<unknown>;
  readonly toolbarEntries: Y.Array<string>;
  /** Designed popup menus: id → { name, items }. */
  readonly popups: Y.Map<Field>;
  readonly popupOrder: Y.Array<string>;
}

export function formTypes(ydoc: Y.Doc, formId: string): FormTypes | null {
  const fy = roots(ydoc).forms.get(formId);
  if (!fy) return null;
  const spec = fy.get("spec");
  const controls = fy.get("controls");
  const order = fy.get("order");
  const code = fy.get("code");
  const commands = fy.get("commands");
  const commandOrder = fy.get("commandOrder");
  const titleCommands = fy.get("titleCommands");
  const toolbar = fy.get("toolbar");
  const toolbarEntries: unknown = toolbar instanceof Y.Map ? toolbar.get("entries") : undefined;
  const popups = fy.get("popups");
  const popupOrder = fy.get("popupOrder");
  const tray = fy.get("tray");
  const trayOrder = fy.get("trayOrder");
  if (
    !(spec instanceof Y.Map) ||
    !(controls instanceof Y.Map) ||
    !(order instanceof Y.Array) ||
    !(code instanceof Y.Text) ||
    !(commands instanceof Y.Map) ||
    !(commandOrder instanceof Y.Array) ||
    !(titleCommands instanceof Y.Array) ||
    !(toolbar instanceof Y.Map) ||
    !(toolbarEntries instanceof Y.Array) ||
    !(popups instanceof Y.Map) ||
    !(popupOrder instanceof Y.Array) ||
    !(tray instanceof Y.Map) ||
    !(trayOrder instanceof Y.Array)
  )
    return null;
  return {
    spec,
    controls: controls as Y.Map<Field>,
    order: order as Y.Array<string>,
    code,
    commands: commands as Y.Map<Field>,
    commandOrder: commandOrder as Y.Array<string>,
    titleCommands: titleCommands as Y.Array<string>,
    toolbar,
    toolbarEntries: toolbarEntries as Y.Array<string>,
    popups: popups as Y.Map<Field>,
    popupOrder: popupOrder as Y.Array<string>,
    tray: tray as Y.Map<Field>,
    trayOrder: trayOrder as Y.Array<string>,
  };
}

/** Every type a form's undo manager watches. */
export function formScope(t: FormTypes): ConstructorParameters<typeof Y.UndoManager>[0] {
  return [
    t.spec,
    t.controls,
    t.order,
    t.code,
    t.commands,
    t.commandOrder,
    t.titleCommands,
    t.toolbar,
    t.popups,
    t.popupOrder,
    t.tray,
    t.trayOrder,
  ];
}

/** A form's, module's or test file's code text (the code editor binds to it). */
export function codeText(ydoc: Y.Doc, unit: string): Y.Text | null {
  const r = roots(ydoc);
  const code = (r.forms.get(unit) ?? r.modules.get(unit) ?? r.tests.get(unit))?.get("code");
  return code instanceof Y.Text ? code : null;
}

/** The form entries that are UserControls (F15). */
const USER_CONTROL = "usercontrol";
const isUserControl = (r: Roots, id: string) => r.forms.get(id)?.get("kind") === USER_CONTROL;

export function formIds(ydoc: Y.Doc): string[] {
  const r = roots(ydoc);
  return orderedIds(
    r.formOrder,
    [...r.forms.keys()].filter((id) => !isUserControl(r, id)),
  );
}

/** The UserControls' ids, in their order. */
export function userControlIds(ydoc: Y.Doc): string[] {
  const r = roots(ydoc);
  return orderedIds(
    r.userControlOrder,
    [...r.forms.keys()].filter((id) => isUserControl(r, id)),
  );
}

// ── Write ───────────────────────────────────────────────────────────────────

// Fields are not listed here: whatever the file format gives a control or a
// form syncs, so a field a later step adds (a control's group, its handler
// names) needs nothing in this module. A top-level field is one map key; a
// field holding a plain object (a control's `props`, a map of handler names)
// is one key PER ENTRY — "props:text" — so two peers changing different
// entries of it merge. Reads go through the file parser, which decides what a
// field means, fills defaults and drops what it does not know.

const SEP = ":";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fields whose entries are records of their own, stored one key per LEAF —
 *  "states:hover:background" — so two peers changing different fields of one
 *  entry (a state look's Background and Foreground) merge. An entry with no
 *  fields is kept as its own key ("states:hover" → {}) so it still exists. */
const DEEP_FIELDS: ReadonlySet<string> = new Set(["states"]);

/** The keys a record is stored under, with their values. `id` is the key of
 *  the map the record sits in, so it is not stored again. */
function flatten(record: object): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(record)) {
    if (key === "id" || value === undefined) continue;
    if (isPlainObject(value))
      for (const [entry, v] of Object.entries(value)) {
        if (v === undefined) continue;
        if (DEEP_FIELDS.has(key) && isPlainObject(v)) {
          const leaves = Object.entries(v).filter(([, leaf]) => leaf !== undefined);
          if (!leaves.length) out.set(key + SEP + entry, {});
          for (const [leaf, lv] of leaves) out.set(key + SEP + entry + SEP + leaf, lv);
        } else out.set(key + SEP + entry, v);
      }
    else out.set(key, value);
  }
  return out;
}

/** The inverse of flatten: "props:text" → { props: { text } },
 *  "states:hover:background" → { states: { hover: { background } } }. A deep
 *  field's whole entry under one key (as a peer before leaf keys wrote it)
 *  merges with its leaves. */
function unflatten(map: Field): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const bagOf = (into: Record<string, unknown>, field: string): Record<string, unknown> =>
    isPlainObject(into[field]) ? into[field] : (into[field] = {});
  for (const [key, value] of map.entries()) {
    const at = key.indexOf(SEP);
    if (at < 0) {
      out[key] = value;
      continue;
    }
    const field = key.slice(0, at);
    const rest = key.slice(at + 1);
    const bag = bagOf(out, field);
    const deep = DEEP_FIELDS.has(field) ? rest.indexOf(SEP) : -1;
    if (deep >= 0) bagOf(bag, rest.slice(0, deep))[rest.slice(deep + 1)] = value;
    else if (DEEP_FIELDS.has(field) && isPlainObject(value)) Object.assign(bagOf(bag, rest), value);
    else bag[rest] = value;
  }
  return out;
}

/** Write what differs between `prev` and `next` (every key when `prev` is
 *  undefined), deleting keys `next` no longer has. Values are JSON: an array
 *  field is compared by content. */
function writeRecord(map: Field, prev: object | undefined, next: object): void {
  const before = prev ? flatten(prev) : new Map<string, unknown>();
  const after = flatten(next);
  for (const [key, value] of after)
    if (!before.has(key) || !sameValue(before.get(key), value)) map.set(key, value);
  for (const key of before.keys()) if (!after.has(key)) map.delete(key);
  // A deep field's whole entry under one key (a peer before leaf keys wrote
  // it) is replaced by the leaves just written. A copy: the loop deletes.
  for (const [key, value] of Array.from(map.entries())) {
    if (!wholeDeepEntry(key, value) || after.has(key)) continue;
    map.delete(key);
    // The leaves `before` already had (read out of the blob) were not
    // written above: write them now.
    for (const [leaf, v] of after)
      if (leaf.startsWith(key + SEP) && !map.has(leaf)) map.set(leaf, v);
  }
}

/** Whether `key` holds a deep field's entry as one blob ("states:hover" →
 *  { background }), not as leaves or the empty-entry marker. */
function wholeDeepEntry(key: string, value: unknown): boolean {
  const parts = key.split(SEP);
  return (
    parts.length === 2 &&
    parts[0] !== undefined &&
    DEEP_FIELDS.has(parts[0]) &&
    isPlainObject(value) &&
    Object.keys(value).length > 0
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return typeof a === "object" && JSON.stringify(a) === JSON.stringify(b);
}

/** A control is stored as its file record, so a value at its default is
 *  never a key: setting a prop back to its default deletes `props:<key>`,
 *  and an omitted key reads back (through the parser) as the default. */
function writeControl(cy: Field, prev: ControlSpec | undefined, next: ControlSpec): void {
  writeRecord(cy, prev && controlRecord(prev), controlRecord(next));
}

/** Turn the shared id list into `next` with the fewest moves, so a peer's
 *  concurrent reorder of other ids survives. */
function writeOrder(arr: Y.Array<string>, next: readonly string[]): void {
  const current = arr.toArray();
  let at = 0;
  for (const [kind, index] of diffSequence(current, next as string[])) {
    if (kind === "keep") at++;
    else if (kind === "del") arr.delete(at, 1);
    else {
      const name = next[index];
      if (name === undefined) throw new RangeError(`Missing order entry at ${String(index)}`);
      arr.insert(at++, [name]);
    }
  }
}

/** Whole-token splices; `tight` trims each to the characters that differ.
 *  An app edit replaces whole identifiers, so two peers renaming the same
 *  form at once merge as a clean concatenation (`class OkCancel is Form`)
 *  that repairRenames can recognise. A repair deletes only the characters it
 *  must, so two peers making the same repair delete the same items. */
function writeCode(text: Y.Text, next: string, tight = false): void {
  const prev = text.toString();
  let splices = tokenSplices(prev, next);
  if (tight)
    splices = splices.map((s) => {
      const old = prev.slice(s.at, s.at + s.del);
      let head = 0;
      while (head < old.length && head < s.ins.length && old[head] === s.ins[head]) head++;
      let tail = 0;
      while (
        tail < old.length - head &&
        tail < s.ins.length - head &&
        old[old.length - 1 - tail] === s.ins[s.ins.length - 1 - tail]
      )
        tail++;
      return {
        at: s.at + head,
        del: old.length - head - tail,
        ins: s.ins.slice(head, s.ins.length - tail),
      };
    });
  applyTokenSplices(text, splices);
}

function sameIds(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  return a.length === b.length && a.every((x, i) => x.id === b[i]?.id);
}

function newForm(forms: Y.Map<Field>, id: string): Field {
  const fy = new Y.Map<unknown>();
  forms.set(id, fy);
  fy.set("spec", new Y.Map());
  fy.set("controls", new Y.Map());
  fy.set("order", new Y.Array<string>());
  fy.set("commands", new Y.Map());
  fy.set("commandOrder", new Y.Array<string>());
  fy.set("titleCommands", new Y.Array<string>());
  const toolbar = new Y.Map<unknown>();
  fy.set("toolbar", toolbar);
  toolbar.set("entries", new Y.Array<string>());
  toolbar.set("labels", DEFAULT_FORM_TOOLBAR.labels);
  fy.set("popups", new Y.Map());
  fy.set("popupOrder", new Y.Array<string>());
  fy.set("code", new Y.Text());
  fy.set("tray", new Y.Map());
  fy.set("trayOrder", new Y.Array<string>());
  return fy;
}

/** A command as it is stored: its file record (parent included). */
function commandFields(m: CommandSpec): object {
  return commandRecord(m);
}

// ── References ──────────────────────────────────────────────────────────────
// The title list, toolbar and popups name commands. Stored by name, a rename
// on one peer would race another peer's concurrent edit of the same list (an
// entry it moved keeps the old name). Stored by id it cannot: the name is
// looked up on read and written back by the command it belongs to.

/** What marks a stored entry as a command's id rather than a literal. */
const REF_PREFIX = "id:";

/** One stored entry as the document reads it: its text, and the command it
 *  refers to (null for a separator, a filler or a name no command has). */
interface Ref {
  readonly name: string;
  readonly id: string | null;
}

/** Entries as stored: a command's name becomes `id:<id>` (the lowest id when
 *  a clash briefly gives two commands one name; a non-host peer writing a
 *  list in that window maps both entries to it, until the host's repair);
 *  anything else stays. */
function encodeRefs(names: readonly string[], commands: readonly CommandSpec[]): string[] {
  const byName = new Map<string, string>();
  for (const c of [...commands].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
    if (!byName.has(c.name)) byName.set(c.name, c.id);
  return names.map((n) => {
    const id = byName.get(n);
    return id === undefined ? n : REF_PREFIX + id;
  });
}

/** Stored entries as the document reads them; an id no command has is gone. */
function decodeRefs(stored: readonly string[], names: ReadonlyMap<string, string>): Ref[] {
  const out: Ref[] = [];
  for (const raw of stored) {
    if (!raw.startsWith(REF_PREFIX)) {
      out.push({ name: raw, id: null });
      continue;
    }
    const id = raw.slice(REF_PREFIX.length);
    const name = names.get(id);
    if (name !== undefined) out.push({ name, id });
  }
  return out;
}

/** command id → name, as stored (what the parser will read). */
function commandNames(t: FormTypes): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, cy] of t.commands) {
    const name = cy.get("name");
    if (typeof name === "string") out.set(id, name);
  }
  return out;
}

/** A form's references with the commands they point at, in the order the
 *  document reads them. */
interface FormRefs {
  readonly titleCommands: readonly Ref[];
  readonly toolbar: readonly Ref[];
  readonly popups: ReadonlyMap<string, readonly Ref[]>;
}

function readRefs(t: FormTypes): FormRefs {
  const names = commandNames(t);
  const popups = new Map<string, readonly Ref[]>();
  for (const [pid, py] of t.popups) {
    const items = py.get("items");
    popups.set(pid, items instanceof Y.Array ? decodeRefs(items.toArray(), names) : []);
  }
  return {
    titleCommands: decodeRefs(t.titleCommands.toArray(), names),
    toolbar: decodeRefs(t.toolbarEntries.toArray(), names),
    popups,
  };
}

function writeForm(
  ydoc: Y.Doc,
  id: string,
  prev: WindowDoc | undefined,
  next: WindowDoc,
  tight: boolean,
): void {
  const t = formTypes(ydoc, id);
  if (!t) throw new TypeError(`Shared form is not initialized: ${id}`);
  if (!prev || prev.form !== next.form)
    writeRecord(t.spec, prev && formSpecRecord(prev.form), formSpecRecord(next.form));
  if (!prev || prev.controls !== next.controls) {
    const before = new Map((prev?.controls ?? []).map((c) => [c.id, c]));
    for (const c of next.controls) {
      const was = before.get(c.id);
      let cy = t.controls.get(c.id);
      if (!cy) {
        cy = new Y.Map<unknown>();
        t.controls.set(c.id, cy);
        writeControl(cy, undefined, c);
      } else if (was !== c) writeControl(cy, was, c);
      before.delete(c.id);
    }
    for (const gone of before.keys()) t.controls.delete(gone);
    if (!prev || !sameIds(prev.controls, next.controls))
      writeOrder(
        t.order,
        next.controls.map((c) => c.id),
      );
  }
  if (!prev || prev.commands !== next.commands) {
    const { commands, commandOrder } = t;
    const before = new Map((prev?.commands ?? []).map((m) => [m.id, m]));
    for (const m of next.commands) {
      const was = before.get(m.id);
      let my = commands.get(m.id);
      if (!my) {
        my = new Y.Map<unknown>();
        commands.set(m.id, my);
        writeRecord(my, undefined, commandFields(m));
      } else if (was !== m) writeRecord(my, was ? commandFields(was) : undefined, commandFields(m));
      before.delete(m.id);
    }
    for (const gone of before.keys()) commands.delete(gone);
    if (!prev || !sameIds(prev.commands, next.commands))
      writeOrder(
        commandOrder,
        next.commands.map((m) => m.id),
      );
  }
  if (!prev || prev.titleCommands !== next.titleCommands)
    writeOrder(t.titleCommands, encodeRefs(next.titleCommands, next.commands));
  if (!prev || prev.toolbar !== next.toolbar) {
    writeOrder(t.toolbarEntries, encodeRefs(next.toolbar.entries, next.commands));
    if (t.toolbar.get("labels") !== next.toolbar.labels)
      t.toolbar.set("labels", next.toolbar.labels);
  }
  if (!prev || prev.popups !== next.popups) {
    const before = new Map((prev?.popups ?? []).map((p) => [p.id, p]));
    for (const p of next.popups) {
      const was = before.get(p.id);
      let py = t.popups.get(p.id);
      if (!py) {
        py = new Y.Map<unknown>();
        t.popups.set(p.id, py);
        py.set("name", p.name);
        py.set("items", new Y.Array<string>());
      } else if (was !== p && py.get("name") !== p.name) py.set("name", p.name);
      const items = py.get("items");
      if (items instanceof Y.Array && (!was || was.items !== p.items))
        writeOrder(items as Y.Array<string>, encodeRefs(p.items, next.commands));
      before.delete(p.id);
    }
    for (const gone of before.keys()) t.popups.delete(gone);
    if (!prev || !sameIds(prev.popups, next.popups))
      writeOrder(
        t.popupOrder,
        next.popups.map((p) => p.id),
      );
  }
  if (!prev || prev.tray !== next.tray) {
    const before = new Map((prev?.tray ?? []).map((x) => [x.id, x]));
    const items = next.tray ?? [];
    for (const item of items) {
      const was = before.get(item.id);
      let my = t.tray.get(item.id);
      const fields = trayItemRecord(item) as Record<string, unknown>;
      if (!my) {
        my = new Y.Map<unknown>();
        t.tray.set(item.id, my);
        writeRecord(my, undefined, fields);
      } else if (was !== item)
        writeRecord(my, was ? (trayItemRecord(was) as Record<string, unknown>) : undefined, fields);
      before.delete(item.id);
    }
    for (const gone of before.keys()) t.tray.delete(gone);
    if (!prev || !sameIds(prev.tray ?? [], items))
      writeOrder(
        t.trayOrder,
        items.map((x) => x.id),
      );
  }
  if (!prev || prev.code !== next.code) writeCode(t.code, next.code, tight);
}

/** Which origin a write from `prev` to `next` carries. */
export function writeOrigin(prev: ProjectDoc | null, next: ProjectDoc): string {
  if (!prev) return ORIGIN_SEED;
  const before = new Map([...prev.forms, ...prev.userControls].map((f) => [f.id, f.doc]));
  const structural = [...next.forms, ...next.userControls].some((f) => {
    const was = before.get(f.id);
    return (
      was !== undefined &&
      (was.form !== f.doc.form ||
        was.controls !== f.doc.controls ||
        was.commands !== f.doc.commands ||
        was.titleCommands !== f.doc.titleCommands ||
        was.toolbar !== f.doc.toolbar ||
        was.popups !== f.doc.popups)
    );
  });
  if (structural) return ORIGIN_EDIT;
  const project =
    prev.project !== next.project ||
    !sameIds(prev.forms, next.forms) ||
    !sameIds(prev.userControls, next.userControls) ||
    !sameIds(prev.modules, next.modules) ||
    next.modules.some((m) => prev.modules.find((p) => p.id === m.id)?.name !== m.name) ||
    !sameIds(prev.tests, next.tests) ||
    next.tests.some((t) => prev.tests.find((p) => p.id === t.id)?.name !== t.name);
  return project ? ORIGIN_PROJECT : ORIGIN_CODE;
}

/**
 * Write what changed from `prev` (the document the Y.Doc holds) to `next`,
 * as one transaction. `prev` null writes everything (the host's seed).
 * Returns the origin used (nothing is written when nothing changed).
 */
export function writeProject(
  ydoc: Y.Doc,
  prev: ProjectDoc | null,
  next: ProjectDoc,
  origin: string = writeOrigin(prev, next),
): string {
  if (prev === next) return origin;
  const r = roots(ydoc);
  const tight = origin === ORIGIN_REPAIR;
  ydoc.transact(() => {
    if (!prev || prev.project !== next.project)
      for (const key of ["name", "description", "defaultTarget", "icon"] as const)
        if (!prev || prev.project[key] !== next.project[key]) r.info.set(key, next.project[key]);
    // The app block is one value (last writer wins), as its text.
    if (!prev || !sameAppSpec(prev.project.app, next.project.app))
      r.info.set("app", JSON.stringify(appSpecRecord(next.project.app)));
    if (!prev || prev.resources !== next.resources)
      r.info.set("resources", JSON.stringify(next.resources ?? []));

    const forms = new Map((prev?.forms ?? []).map((f) => [f.id, f.doc]));
    for (const f of next.forms) {
      if (!r.forms.has(f.id)) {
        newForm(r.forms, f.id);
        writeForm(ydoc, f.id, undefined, f.doc, tight);
      } else if (forms.get(f.id) !== f.doc) writeForm(ydoc, f.id, forms.get(f.id), f.doc, tight);
      forms.delete(f.id);
    }
    for (const gone of forms.keys()) r.forms.delete(gone);
    if (!prev || !sameIds(prev.forms, next.forms))
      writeOrder(
        r.formOrder,
        next.forms.map((f) => f.id),
      );

    // UserControls are form entries marked as such (F15).
    const units = new Map((prev?.userControls ?? []).map((u) => [u.id, u.doc]));
    for (const u of next.userControls) {
      if (!r.forms.has(u.id)) {
        newForm(r.forms, u.id).set("kind", USER_CONTROL);
        writeForm(ydoc, u.id, undefined, u.doc, tight);
      } else if (units.get(u.id) !== u.doc) writeForm(ydoc, u.id, units.get(u.id), u.doc, tight);
      units.delete(u.id);
    }
    for (const gone of units.keys()) r.forms.delete(gone);
    if (!prev || !sameIds(prev.userControls, next.userControls))
      writeOrder(
        r.userControlOrder,
        next.userControls.map((u) => u.id),
      );

    // Records (F16): one Y.Map per Record, its fields and rules as JSON.
    const records = new Map((prev?.records ?? []).map((u) => [u.id, u]));
    for (const u of next.records) {
      let my = r.records.get(u.id);
      const was = records.get(u.id);
      if (!my) {
        my = new Y.Map<unknown>();
        r.records.set(u.id, my);
      }
      if (!was || was.name !== u.name) my.set("name", u.name);
      if (!was || was.fields !== u.fields) my.set("fields", JSON.stringify(u.fields));
      if (!was || was.rules !== u.rules) my.set("rules", JSON.stringify(u.rules));
      records.delete(u.id);
    }
    for (const gone of records.keys()) r.records.delete(gone);
    if (!prev || !sameIds(prev.records, next.records))
      writeOrder(
        r.recordOrder,
        next.records.map((u) => u.id),
      );

    writeCodeUnits(r.modules, r.moduleOrder, prev?.modules ?? null, next.modules, tight);
    writeCodeUnits(r.tests, r.testOrder, prev?.tests ?? null, next.tests, tight);
  }, origin);
  return origin;
}

/** Modules and test files: each a name and a code text, in an order. */
function writeCodeUnits(
  map: Y.Map<Field>,
  order: Y.Array<string>,
  prev: readonly ModuleDoc[] | null,
  next: readonly ModuleDoc[],
  tight: boolean,
): void {
  const known = new Map((prev ?? []).map((m) => [m.id, m]));
  for (const m of next) {
    let my = map.get(m.id);
    const was = known.get(m.id);
    if (!my) {
      my = new Y.Map<unknown>();
      map.set(m.id, my);
      my.set("code", new Y.Text());
    }
    if (!was || was.name !== m.name) my.set("name", m.name);
    if (!was || was.code !== m.code) writeCode(my.get("code") as Y.Text, m.code, tight);
    known.delete(m.id);
  }
  for (const gone of known.keys()) map.delete(gone);
  if (!prev || !sameIds(prev, next))
    writeOrder(
      order,
      next.map((m) => m.id),
    );
}

// ── Read ────────────────────────────────────────────────────────────────────

/** A shared id list as the document reads it: each id once (a concurrent
 *  move of the same id by two peers leaves it twice), only ids that exist,
 *  and any that exist but are missing (a concurrent add) after, by id. */
function orderedIds(arr: Y.Array<string>, existing: readonly string[]): string[] {
  const live = new Set(existing);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of arr.toArray())
    if (live.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  for (const id of [...existing].sort()) if (!seen.has(id)) out.push(id);
  return out;
}

function readControl(id: string, cy: Field | undefined): Record<string, unknown> {
  if (!cy) throw new TypeError(`Shared control record is missing: ${id}`);
  return { id, ...unflatten(cy) };
}

function readForm(ydoc: Y.Doc, id: string, userControl = false): WindowDoc | null {
  const t = formTypes(ydoc, id);
  if (!t) return null;
  const ids = orderedIds(t.order, [...t.controls.keys()]);
  const commandIds = orderedIds(t.commandOrder, [...t.commands.keys()]);
  const refs = readRefs(t);
  const popupIds = orderedIds(t.popupOrder, [...t.popups.keys()]);
  const trayIds = orderedIds(t.trayOrder, [...t.tray.keys()]);
  return parseFormRecord(
    {
      window: unflatten(t.spec),
      controls: ids.map((cid) => readControl(cid, t.controls.get(cid))),
      ...(trayIds.length ? { tray: trayIds.map((tid) => readControl(tid, t.tray.get(tid))) } : {}),
      commands: commandIds.map((cid) => readControl(cid, t.commands.get(cid))),
      ...(refs.titleCommands.length
        ? { titleCommands: refs.titleCommands.map((r) => r.name) }
        : {}),
      toolbar: {
        entries: refs.toolbar.map((r) => r.name),
        labels: t.toolbar.get("labels") ?? DEFAULT_FORM_TOOLBAR.labels,
      },
      ...(popupIds.length
        ? {
            popups: popupIds.map((pid) => {
              const popup = t.popups.get(pid);
              if (!popup) throw new TypeError(`Shared popup record is missing: ${pid}`);
              return {
                id: pid,
                name: popup.get("name"),
                items: (refs.popups.get(pid) ?? []).map((r) => r.name),
              };
            }),
          }
        : {}),
      code: t.code.toString(),
    },
    `windows[${id}].`,
    { userControl },
  );
}

/** The project the Y.Doc holds, or null before it holds one (a peer that has
 *  not synced yet). Throws a FormParseError on a document that does not
 *  validate. The startup object falls back to the first form when its form
 *  was removed. */
export function readProject(ydoc: Y.Doc): ProjectDoc | null {
  const r = roots(ydoc);
  const forms: ProjectForm[] = [];
  for (const id of formIds(ydoc)) {
    const doc = readForm(ydoc, id);
    if (doc) forms.push({ id, doc });
  }
  if (!forms.length) return null;
  const userControls: ProjectForm[] = [];
  for (const id of userControlIds(ydoc)) {
    const doc = readForm(ydoc, id, true);
    if (doc) userControls.push({ id, doc });
  }
  const codeUnits = (map: Y.Map<Field>, order: Y.Array<string>): ModuleDoc[] =>
    orderedIds(order, [...map.keys()]).flatMap((id) => {
      const my = map.get(id);
      if (!my) throw new TypeError(`Shared code record is missing: ${id}`);
      const name = my.get("name");
      const code = my.get("code");
      return typeof name === "string" && code instanceof Y.Text
        ? [{ id, name, code: code.toString() }]
        : [];
    });
  const modules = codeUnits(r.modules, r.moduleOrder);
  const tests = codeUnits(r.tests, r.testOrder);
  const records: RecordUnit[] = orderedIds(r.recordOrder, [...r.records.keys()]).flatMap((id) => {
    const my = r.records.get(id);
    if (!my) throw new TypeError(`Shared record definition is missing: ${id}`);
    const name = my.get("name");
    const fields = my.get("fields");
    const rules = my.get("rules");
    if (typeof name !== "string") return [];
    try {
      const unit = parseRecordUnit(
        {
          id,
          name,
          fields: typeof fields === "string" ? JSON.parse(fields) : [],
          rules: typeof rules === "string" ? JSON.parse(rules) : [],
        },
        `records[${id}].`,
      );
      return [unit];
    } catch {
      return [];
    }
  });
  const text = (key: string) => {
    const value = r.info.get(key);
    return typeof value === "string" ? value : "";
  };
  const project: ProjectInfo = resolveDefaultTarget({
    name: text("name"),
    description: text("description"),
    defaultTarget: text("defaultTarget"),
    startup: forms[0]?.id ?? STARTUP_MAIN,
    icon: text("icon"),
    app: parseAppSpec(text("app") ? JSON.parse(text("app")) : null),
  });
  const resourcesText = text("resources");
  const resources = parseProjectResources(resourcesText ? JSON.parse(resourcesText) : []);
  return {
    version: PROJECT_VERSION,
    project,
    forms,
    modules,
    tests,
    userControls,
    records,
    ...(resources.length ? { resources } : {}),
  };
}

// ── Merge repairs ───────────────────────────────────────────────────────────
// Rules applied after a peer's changes arrive, each written back so every
// peer converges. Each is written only by a peer that has the knowledge to
// write it, so no two peers race to write different answers.

/**
 * Two peers renamed the same form (or module) at once. The name is one
 * field — last writer wins, and both peers agree which. But each rename also
 * rewrote the class line in the code, and those token rewrites both land:
 * `class Form1` renamed to Ok by one peer and Cancel by the other merges as
 * `class OkCancel`. The peer whose name LOST sees its name change from L
 * (its own) to W, and it alone knows L — so it takes its own rewrite back
 * out, leaving `class Cancel`. Deleting the same characters is idempotent
 * in Yjs, so even two peers doing it converge. (A control's rename writes
 * no code: its handlers are methods whose names mean nothing.)
 */
export function repairRenames(before: ProjectDoc, after: ProjectDoc): ProjectDoc {
  let changed = false;
  const wasChanged = () => changed;
  const renames = (pairs: Array<[string, string]>, code: string) => {
    let out = code;
    for (const [lost, won] of pairs) out = fixConcatenations(out, lost, won);
    if (out !== code) changed = true;
    return out;
  };
  const forms = after.forms.map((f) => {
    const was = before.forms.find((b) => b.id === f.id)?.doc;
    if (!was) return f;
    const pairs: Array<[string, string]> = [];
    if (was.form.name !== f.doc.form.name) pairs.push([was.form.name, f.doc.form.name]);
    if (!pairs.length) return f;
    const code = renames(pairs, f.doc.code);
    return code === f.doc.code ? f : { id: f.id, doc: { ...f.doc, code } };
  });
  const codeUnits = (was: readonly ModuleDoc[], now: readonly ModuleDoc[]) =>
    now.map((m) => {
      const old = was.find((b) => b.id === m.id);
      if (!old || old.name === m.name) return m;
      const code = renames([[old.name, m.name]], m.code);
      return code === m.code ? m : { ...m, code };
    });
  const modules = codeUnits(before.modules, after.modules);
  const tests = codeUnits(before.tests, after.tests);
  return wasChanged() ? { ...after, forms, modules, tests } : after;
}

/** One peer's `lost` rename concatenated with the winner's `won` in a class
 *  line (`class <Name>`). */
function fixConcatenations(code: string, lost: string, won: string): string {
  const tokens = codeTokens(code);
  let hit = false;
  const hadHit = () => hit;
  let prevWord = "";
  const out = tokens.map((t) => {
    const fixed = prevWord === "class" && (t === lost + won || t === won + lost) ? won : t;
    if (fixed !== t) hit = true;
    if (!/^\s+$/.test(t)) prevWord = t;
    return fixed;
  });
  return hadHit() ? out.join("") : code;
}

/**
 * A container was deleted while another peer put a control in it (drew one
 * inside, pasted into it, dragged one in). The delete wins — the container
 * and what the deleting peer knew was in it are gone — but the newcomer is
 * not lost: it lands on the form (or the nearest surviving container) where
 * it was on screen. Only a peer whose document still had the container can
 * say where that was, and the peer that put the control there always did.
 */
export function rescueOrphans(before: ProjectDoc, after: ProjectDoc): ProjectDoc {
  let changed = false;
  const wasChanged = () => changed;
  const forms = after.forms.map((f) => {
    const was = before.forms.find((b) => b.id === f.id)?.doc;
    if (!was) return f;
    const live = new Set(f.doc.controls.map((c) => c.id));
    const wasById = new Map(was.controls.map((c) => [c.id, c]));
    let doc = f.doc;
    const controls = f.doc.controls.map((c) => {
      const old = wasById.get(c.id);
      // The parser already dropped the dangling parent; `before` still has
      // it. A control the other peer moved out on purpose has new x/y.
      if (c.parent !== undefined || !old?.parent || live.has(old.parent)) return c;
      if (c.x !== old.x || c.y !== old.y) return c;
      // Climb to the nearest container that survived.
      let parent: string | undefined = old.parent;
      while (parent && !live.has(parent)) parent = wasById.get(parent)?.parent;
      const at = absoluteRect(was, c.id);
      const base = parent ? absoluteRect(was, parent) : null;
      if (!at) return c;
      const { parent: _gone, ...rest } = c;
      changed = true;
      return {
        ...rest,
        x: at.x - (base?.x ?? 0),
        y: at.y - (base?.y ?? 0),
        ...(parent ? { parent } : {}),
      };
    });
    if (controls.some((c, i) => c !== f.doc.controls[i])) doc = { ...f.doc, controls };
    return doc === f.doc ? f : { id: f.id, doc };
  });
  return wasChanged() ? { ...after, forms } : after;
}

/**
 * Two peers each added a control at once and both took the next free name
 * (`button3`). The host — the one writer every session has — keeps the name
 * on the lower id and gives each other one the next free name. Controls and
 * commands and popups clash only on their own form (M2: they are the form's
 * getters; two peers may add `button1` to different forms); forms and modules clash
 * across the project (one Wren module's classes), and a form's or module's
 * class line follows. A control's handlers are left alone: both controls'
 * would be `button3_…`, and nothing says which is whose.
 *
 * The title list, toolbar and popups refer to commands by NAME in the
 * document, so two commands named alike are indistinguishable there. Given
 * the shared document (`ydoc`), the references are read back with the ids
 * they are stored under, and a renamed command's entries are renamed with it
 * — each entry keeps the command it was added for. Without it (or when the
 * lists no longer line up) the references are left as they are.
 */
export function uniqueNames(p: ProjectDoc, ydoc?: Y.Doc): ProjectDoc {
  type Owner = { id: string };
  const renamed = new Map<string, string>(); // owner id → new name
  /** Rename every owner of a clashing name but the lowest id. */
  const settle = (named: readonly (Owner & { name: string })[], ok: (name: string) => boolean) => {
    const byName = new Map<string, Owner[]>();
    for (const o of named) byName.set(o.name, [...(byName.get(o.name) ?? []), o]);
    const taken = new Set(byName.keys());
    for (const [name, owners] of byName) {
      if (owners.length < 2) continue;
      const stem = name.replace(/\d+$/, "");
      const sorted = [...owners].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const owner of sorted.slice(1)) {
        let n = 1;
        while (taken.has(`${stem}${String(n)}`) || !ok(`${stem}${String(n)}`)) n++;
        taken.add(`${stem}${String(n)}`);
        renamed.set(owner.id, `${stem}${String(n)}`);
      }
    }
  };
  settle(
    [
      ...p.forms.map((f) => ({ id: f.id, name: f.doc.form.name })),
      ...p.modules.map((m) => ({ id: m.id, name: m.name })),
      ...p.tests.map((t) => ({ id: t.id, name: t.name })),
    ],
    () => true,
  );
  for (const f of p.forms) {
    const members = formCodeMembers(f.doc);
    settle(
      [
        ...f.doc.controls.map((c) => ({ id: c.id, name: c.name })),
        ...f.doc.commands.map((m) => ({ id: m.id, name: m.name })),
        ...f.doc.popups.map((q) => ({ id: q.id, name: q.name })),
      ],
      (name) => !members.has(name),
    );
  }
  if (!renamed.size) return p;
  const refsOf = (f: ProjectForm): FormRefs | null => {
    const t = ydoc && formTypes(ydoc, f.id);
    return t ? readRefs(t) : null;
  };
  return {
    ...p,
    forms: p.forms.map((f) => {
      const formName = renamed.get(f.id);
      const controls = f.doc.controls.map((c) => {
        const name = renamed.get(c.id);
        return name ? { ...c, name, props: renameText(c, name) } : c;
      });
      const commands = f.doc.commands.map((m) => {
        const name = renamed.get(m.id);
        return name ? { ...m, name } : m;
      });
      const popups = f.doc.popups.map((q) => {
        const name = renamed.get(q.id);
        return name ? { ...q, name } : q;
      });
      const refs = commands.some((m, i) => m !== f.doc.commands[i]) ? refsOf(f) : null;
      const follow = (names: readonly string[], list: readonly Ref[] | undefined) =>
        refs && list ? followRenames(names, list, renamed) : names;
      const titleCommands = follow(f.doc.titleCommands, refs?.titleCommands);
      const toolbarEntries = follow(f.doc.toolbar.entries, refs?.toolbar);
      const toolbar =
        toolbarEntries === f.doc.toolbar.entries
          ? f.doc.toolbar
          : { ...f.doc.toolbar, entries: toolbarEntries };
      const popupsFollowed = popups.map((q) => {
        const items = follow(q.items, refs?.popups.get(q.id));
        return items === q.items ? q : { ...q, items };
      });
      const changed =
        formName !== undefined ||
        controls.some((c, i) => c !== f.doc.controls[i]) ||
        commands.some((m, i) => m !== f.doc.commands[i]) ||
        popupsFollowed.some((q, i) => q !== f.doc.popups[i]) ||
        titleCommands !== f.doc.titleCommands;
      if (!changed) return f;
      return {
        id: f.id,
        doc: {
          ...f.doc,
          form: formName ? { ...f.doc.form, name: formName } : f.doc.form,
          controls,
          commands,
          titleCommands,
          toolbar,
          popups: popupsFollowed,
          code: formName ? renameFormClass(f.doc.code, f.doc.form.name, formName) : f.doc.code,
        },
      };
    }),
    modules: p.modules.map((m) => {
      const name = renamed.get(m.id);
      return name ? { ...m, name, code: renameFormClass(m.code, m.name, name) } : m;
    }),
    tests: p.tests.map((t) => {
      const name = renamed.get(t.id);
      return name ? { ...t, name, code: renameFormClass(t.code, t.name, name) } : t;
    }),
  };
}

/** `names` with the entries of renamed commands read under their new
 *  names; `names` itself when `refs` does not line up with it (the document
 *  moved on) or nothing changes. */
function followRenames(
  names: readonly string[],
  refs: readonly Ref[],
  renamed: ReadonlyMap<string, string>,
): readonly string[] {
  if (refs.length !== names.length || refs.some((r, i) => r.name !== names[i])) return names;
  let changed = false;
  const wasChanged = () => changed;
  const out = names.map((n, i) => {
    const ref = refs[i];
    if (ref === undefined) throw new RangeError(`Missing rename reference at ${String(i)}`);
    const to = ref.id === null ? undefined : renamed.get(ref.id);
    if (to === undefined) return n;
    changed = true;
    return to;
  });
  return wasChanged() ? out : names;
}

/** A new control's text is its name (button3) — every prop its descriptor
 *  starts as the name; follow the rename while it still is. */
function renameText(c: ControlSpec, name: string): ControlSpec["props"] {
  const props = { ...c.props };
  // A UserControl's instance stores only what its host set: no name keys.
  const kind = builtinControlType(c.type);
  for (const key of kind ? nameKeys(kind) : []) if (props[key] === c.name) props[key] = name;
  return props;
}

/**
 * Every repair this peer should write after `before` became `after` by
 * someone else's change. The host also keeps names unique.
 */
export function repairMerge(
  before: ProjectDoc,
  after: ProjectDoc,
  host: boolean,
  ydoc?: Y.Doc,
): ProjectDoc {
  let out = repairRenames(before, after);
  out = rescueOrphans(before, out);
  if (host) out = uniqueNames(out, ydoc);
  return out;
}
