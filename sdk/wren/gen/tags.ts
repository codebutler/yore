import { defined as checkedInvariant } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
// The `@wren-*` JSDoc vocabulary (docs/superpowers/plans/2026-09-23-wren-
// bindings-generation.md § 5.4, .claude/rules/wren.md § Bindings). A tag is
// the ONLY way to settle what a declaration's types and names cannot: no
// side table, no config. Every tag is validated here — an unknown `@wren-`
// tag, a tag on a declaration kind it does not apply to, or an argument that
// does not parse is a generation error naming the declaration.
//
// Tags that name a PARAMETER take its name first (`@wren-int index`,
// `@wren-callback fn once`, `@wren-hidden opts`), on the function or method
// that declares it. `@wren-hidden` followed by more than one word hides the
// declaration itself; the words say why.
//
// Pure: parses tag text handed in by the program walk (program.ts).

/** What `@wren-template` declares (see `Tags.template`). */
export interface TemplateTag {
  readonly default?: string;
  readonly across?: { readonly key: string; readonly value: string };
  readonly picks?: string;
  readonly fills?: string;
}

/** Where a tag was written. */
export type TagSite = "module" | "class" | "member" | "field";

/** One `@wren-*` tag as written. */
export interface RawTag {
  readonly name: string;
  readonly text: string;
}

export type CallbackLifetime =
  | { readonly kind: "once" }
  | { readonly kind: "held" }
  | { readonly kind: "member"; readonly member: string };

/** One `@wren-slot`: the Widget parameter, the slot's name, its label. A
 *  keyed slot (`@wren-slot widget value=tabLabels Page`) is one slot per
 *  value of a list property: the slot's name is the `key` parameter's
 *  argument, and `list` the property whose values name them. */
export interface TagSlot {
  readonly param: string;
  readonly name: string;
  readonly label: string;
  readonly keyed?: { readonly param: string; readonly list: string };
}

/** `@wren-coalesce`'s rule (the bindings' EventCoalesce). */
export interface EventCoalesceTag {
  readonly when?: { readonly field: string; readonly equals: string };
  readonly per?: string;
}

/** Everything the tags on one declaration say. */
export interface Tags {
  /** `@wren-service [Name]` (module): the module is generated; its exported
   *  functions are the static members of the class `Name`. */
  readonly service?: { readonly name: string | null };
  /** `@wren-thread vm` (module): the module's host side runs in the VM's
   *  own thread (the program's worker), answered synchronously through
   *  `LocalHost_.local` — for pure or thread-owned APIs a program calls
   *  many times a frame (drawing). */
  readonly thread?: "vm";
  readonly hidden: boolean;
  /** Optional parameters dropped from the Wren signature. */
  readonly hiddenParams: ReadonlySet<string>;
  readonly name?: string;
  readonly paramNames: ReadonlyMap<string, string>;
  readonly instance: boolean;
  readonly static: boolean;
  readonly value: boolean;
  readonly handle: boolean;
  /** `@wren-type <expr>`: the member's (or field's) wire type. */
  readonly type?: string;
  readonly paramTypes: ReadonlyMap<string, string>;
  readonly int: boolean;
  readonly intParams: ReadonlySet<string>;
  readonly text: boolean;
  readonly textParams: ReadonlySet<string>;
  readonly callbacks: ReadonlyMap<string, CallbackLifetime>;
  readonly nowait: boolean;
  readonly local: boolean;
  /** `@wren-local <field>.<method>`: the VM body also calls that member of
   *  the value's field (a DragStart sample's `source.cancelDrag`), so a
   *  block that calls it acts at once instead of being read afterwards. */
  readonly localThen?: string;
  // Widget and designer tags (G1+): parsed and validated now so a
  // misplaced one fails today, generated from when their phase lands.
  readonly reads?: string;
  readonly event?: string;
  /** `@wren-coalesce [field=value] [per=field]` (an `on<Stem>` hook): a
   *  flood of the event merges while a block's call waits — every call, or
   *  only those whose sample's `field` is `value`, and with `per` only calls
   *  whose samples agree on that field. */
  readonly coalesce?: EventCoalesceTag;
  /** A block parameter named by `@wren-coalesce <param>`. */
  readonly coalesceParam?: string;
  /** `@wren-borrowed`: an event's sample must run before its host call returns. */
  readonly borrowed?: boolean;
  /** `@wren-hold key`: the event's key default is held for the block. */
  readonly hold?: "key";
  readonly control?: string;
  /** `@wren-category <Name>`: the Toolbox group a `@wren-control` sits in. */
  readonly category?: string;
  readonly container?: string;
  /** `@wren-slot <param> <name> [Label…]` (a constructor or a one-widget
   *  setter): the parameter is a named child container a designer fills
   *  (SplitView's panes, Artboard's surface). */
  readonly slots: readonly TagSlot[];
  readonly design?: string;
  readonly default?: string;
  /** `@wren-tray`: a non-visual class Wrench's designer shows in its
   *  component tray (Signal, Computed, Timer; data sources, Room later).
   *  The tag's text: `icon=<glyph>`, the chip's glyph. */
  readonly tray?: string;
  /** `@wren-operator []` (an instance method of a handle class): Wren
   *  calls the method as `object[index]`; the TypeScript name stays the
   *  host's call target. The program walk (program.ts) checks the rest of
   *  its shape: one required index, a result. */
  readonly operator?: "[]";
  /** `@wren-template [default=<member>] [across=<setter>:<value>]
   *  [picks=<setter>] [fills=<setter>]` (the hook that asks for rows,
   *  `onRowNeeded`): a
   *  designer's row template fills the class's rows on request. `default`
   *  names a public member whose rows the class shows when no template is
   *  given; `across` the enum setter whose value `value` lays the rows out
   *  across (a row each column wide) rather than down; `picks` the boolean
   *  setter that says whether the user may pick a row; `fills` the boolean
   *  setter that says whether the rows share the list's length. */
  readonly template?: TemplateTag;
  /** `@wren-exclusive-group <setter>` (a control class): the control is one
   *  of a set of exclusive options (a Radio). A designer names each set
   *  through the fluent one-string `setter`, one set per form and
   *  container. A subclass inherits it. */
  readonly exclusiveGroup?: string;
  /** `@wren-placed <call> …` (a control class): the fluent calls a designer
   *  makes on the control when it sits in a fixed box on a form, in order
   *  (`minW=0 overflow=hidden nowrap`: `name` with no arguments, or
   *  `name=arg[,arg…]`, a number when it reads as one). A subclass
   *  inherits them; its own list replaces them. */
  readonly placed?: readonly PlacedCall[];
  /** `@wren-design-outline <reader>` (a control class): the reader whose
   *  falsy answer means the control shows nothing of itself, so a designer
   *  outlines it. A subclass inherits it. */
  readonly designOutline?: string;
  /** `@wren-role container` (a control class): the one plain container a
   *  designer makes when it needs a box (a slot's, a stand-in for a missing
   *  control, Wrap in Box). Not inherited. */
  readonly role?: "container";
  /** `@wren-paint-surface [event=<Event> painter=<field> [update=<Event>]]`
   *  (a control class): the control shows a picture. With `event`, a
   *  program paints it in that event, drawing with the sample's `painter`
   *  field, and `update` is the event that starts each animated frame;
   *  bare, it paints itself. A subclass inherits it, through a private
   *  ancestor too. */
  readonly paintSurface?: PaintSurfaceTag;
  /** `@wren-spec <key>` (a fluent method of one record parameter): the
   *  record is a structured design property a designer stores under `key`
   *  (a table's columns) and hands the method whole. Its field types are
   *  the schema; `@wren-default` on the method is its JSON default. */
  readonly spec?: string;
  /** `@wren-editor <id>` (a `@wren-spec` method): the designer edits the
   *  spec with the editor registered under `id`, never by the widget's name. */
  readonly editor?: string;
  /** `@wren-formula [<target>] [or=<field>]` (a String field of a spec's
   *  record): the field is a Wren formula a designer evaluates per item
   *  (`item`, `index`). With `target`, each result goes, in list order,
   *  into that list field of the row a `@wren-rows` setter takes; an empty
   *  formula falls back to the `or` field's (else gives ""). */
  readonly formula?: FormulaTag;
  /** `@wren-rows-from <value>` (a top-level enum field of a spec's record):
   *  the control's rows come from its Items (`@wren-rows`) while the field
   *  holds `value`, and from the spec itself otherwise. */
  readonly rowsFrom?: string;
  /** `@wren-rows [dim=<field>]` (a fluent setter of one List of records with an `id`):
   *  `items(source) {|item, index| row }` keeps one row value per item,
   *  kept by identity like the on-request rows, and hands them all to this
   *  setter, each with its key as `id`; the class's keyed pick
   *  (`selectedKey`, `onSelectionChange`) gives `selectedItem`. `dim` names
   *  the row's boolean a designer sets on the copies it sketches. */
  readonly rows?: { readonly dim?: string };
  /** `@wren-cell-template` (a boolean field of a list of records with an
   *  `id`, in a spec's record): the entries whose field is true are columns
   *  whose cells a designer's template fills, one slot per entry id. */
  readonly cellTemplate?: true;
  /** `@wren-cells` (the hook that asks for a cell: `onCellNeeded`, beside
   *  `onCellReleased`): a designer's cell templates fill the cells it asks
   *  for, and `cells(column) {|item, index| widget }` builds them per item
   *  of the class's `@wren-rows`. */
  readonly cells?: true;
  /** `@wren-ts-only <reason>` / `@wren-after-release <reason>` (a class, a
   *  member, a field, a module export): the declaration is public in
   *  TypeScript and left out of Wren, by design or until the work lands.
   *  The reason is a sentence a program's author reads in Help. */
  readonly notInWren?: NotInWrenTag;
  /** `@wren-tray-dispose <member>` (a `@wren-tray` class): the public
   *  instance method, taking nothing, that lets an item go when its form
   *  unloads (a Timer's `cancel`). */
  readonly trayDispose?: string;
}

/** What `@wren-ts-only` / `@wren-after-release` declare. */
export interface NotInWrenTag {
  /** "ts-only": Wren cannot have it, by design; "after-release": Wren gets
   *  it when the work lands. */
  readonly kind: "ts-only" | "after-release";
  readonly reason: string;
}

/** What `@wren-formula` declares. */
export interface FormulaTag {
  readonly target?: string;
  readonly or?: string;
}

/** What `@wren-paint-surface` declares. */
export interface PaintSurfaceTag {
  readonly event?: string;
  readonly painter?: string;
  readonly update?: string;
}

/** One `@wren-placed` call: a fluent member and its arguments. */
export type PlacedCall = readonly [string, ...(string | number)[]];

interface TagSpec {
  readonly sites: readonly TagSite[];
  /** "none": no argument; "word": one identifier; "text": anything. */
  readonly arg: "none" | "word" | "optional-word" | "text" | "param" | "param-word" | "param-text";
}

/** The complete vocabulary. Adding a tag is a generator change with a
 *  consumer, like adding a widget. */
export const TAG_VOCABULARY: Readonly<Record<string, TagSpec>> = {
  "wren-service": { sites: ["module"], arg: "optional-word" },
  "wren-thread": { sites: ["module"], arg: "word" },
  "wren-hidden": { sites: ["class", "member", "field"], arg: "optional-word" },
  "wren-name": { sites: ["class", "member", "field"], arg: "text" },
  "wren-instance": { sites: ["member"], arg: "none" },
  "wren-static": { sites: ["member"], arg: "none" },
  "wren-value": { sites: ["class"], arg: "none" },
  "wren-handle": { sites: ["class"], arg: "none" },
  "wren-type": { sites: ["member", "field"], arg: "text" },
  "wren-int": { sites: ["member", "field"], arg: "optional-word" },
  "wren-text": { sites: ["member", "field"], arg: "optional-word" },
  "wren-reads": { sites: ["member"], arg: "text" },
  "wren-event": { sites: ["member"], arg: "word" },
  "wren-coalesce": { sites: ["member"], arg: "text" },
  "wren-borrowed": { sites: ["member"], arg: "none" },
  "wren-hold": { sites: ["member"], arg: "word" },
  "wren-callback": { sites: ["member"], arg: "param-word" },
  "wren-nowait": { sites: ["member"], arg: "none" },
  "wren-local": { sites: ["member", "field"], arg: "optional-word" },
  "wren-control": { sites: ["class"], arg: "text" },
  "wren-category": { sites: ["class"], arg: "text" },
  "wren-container": { sites: ["class"], arg: "text" },
  "wren-slot": { sites: ["member"], arg: "param-text" },
  "wren-design": { sites: ["member"], arg: "text" },
  "wren-default": { sites: ["member"], arg: "text" },
  "wren-tray": { sites: ["class"], arg: "text" },
  "wren-operator": { sites: ["member"], arg: "text" },
  "wren-template": { sites: ["member"], arg: "text" },
  "wren-exclusive-group": { sites: ["class"], arg: "word" },
  "wren-placed": { sites: ["class"], arg: "text" },
  "wren-design-outline": { sites: ["class"], arg: "word" },
  "wren-role": { sites: ["class"], arg: "word" },
  "wren-paint-surface": { sites: ["class"], arg: "text" },
  "wren-spec": { sites: ["member"], arg: "word" },
  "wren-editor": { sites: ["member"], arg: "word" },
  "wren-formula": { sites: ["field"], arg: "text" },
  "wren-rows": { sites: ["member"], arg: "text" },
  "wren-rows-from": { sites: ["field"], arg: "word" },
  "wren-cell-template": { sites: ["field"], arg: "none" },
  "wren-cells": { sites: ["member"], arg: "none" },
  "wren-ts-only": { sites: ["class", "member", "field"], arg: "text" },
  "wren-after-release": { sites: ["class", "member", "field"], arg: "text" },
  "wren-tray-dispose": { sites: ["class"], arg: "word" },
};

/** Tags a subscript operator cannot carry, and why: each would make it
 *  something other than an instance method Wren calls as `object[index]`. */
const OPERATOR_CONFLICTS: readonly (readonly [string, (t: Partial<Tags>) => boolean, string])[] = [
  ["wren-name", (t) => t.name !== undefined, "the operator is its Wren name"],
  ["wren-static", (t) => t.static === true, "a subscript is an instance member"],
  ["wren-instance", (t) => t.instance === true, "it is already an instance method"],
  ["wren-nowait", (t) => t.nowait === true, "a subscript answers a value"],
  ["wren-local", (t) => t.local === true, "a subscript is answered by the host"],
  ["wren-hidden", (t) => t.hidden === true, "a hidden member has no operator"],
  ["wren-reads", (t) => t.reads !== undefined, "a subscript is not a reader"],
  ["wren-event", (t) => t.event !== undefined, "a subscript is not an event"],
  ["wren-coalesce", (t) => t.coalesce !== undefined, "a subscript is not an event"],
  ["wren-borrowed", (t) => t.borrowed === true, "a subscript is not an event"],
  ["wren-hold", (t) => t.hold !== undefined, "a subscript is not an event"],
  ["wren-design", (t) => t.design !== undefined, "a subscript is not a designer row"],
  ["wren-default", (t) => t.default !== undefined, "a subscript is not a designer row"],
];

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parse and validate the `@wren-*` tags on one declaration. `where` names
 *  it in errors (`sdk/std/time.ts: sleep`). */
export function readTags(
  raw: readonly RawTag[],
  site: TagSite,
  where: string,
): {
  tags: Tags;
  errors: string[];
} {
  const errors: string[] = [];
  const hiddenParams = new Set<string>();
  const paramNames = new Map<string, string>();
  const paramTypes = new Map<string, string>();
  const intParams = new Set<string>();
  const textParams = new Set<string>();
  const callbacks = new Map<string, CallbackLifetime>();
  const slots: TagSlot[] = [];
  let operatorTags = 0;
  const t: {
    -readonly [K in keyof Tags]?: Tags[K];
  } = {};
  for (const { name, text: rawText } of raw) {
    if (!name.startsWith("wren-")) continue;
    const text = rawText.trim();
    const spec = propertyAt(TAG_VOCABULARY, name);
    const fail = (why: string) => errors.push(`${where}: @${name} ${why}`);
    if (!spec) {
      fail(`is not a @wren-* tag (see .claude/rules/wren.md § Bindings).`);
      continue;
    }
    if (!spec.sites.includes(site)) {
      fail(`does not apply to a ${site} (only: ${spec.sites.join(", ")}).`);
      continue;
    }
    const words = text ? text.split(/\s+/) : [];
    const word = () => {
      if (words.length !== 1 || !IDENT.test(checkedInvariant(words[0], "required words[0]"))) {
        fail(`takes one name, got "${text}".`);
        return null;
      }
      return checkedInvariant(words[0], "required words[0]");
    };
    switch (name) {
      case "wren-service":
        if (words.length > 1 || (words[0] && !IDENT.test(words[0])))
          fail(`takes at most a class name, got "${text}".`);
        else t.service = { name: words[0] ?? null };
        break;
      case "wren-thread": {
        const w = word();
        if (w === "vm") t.thread = "vm";
        else if (w) fail(`takes "vm" (the VM's own thread), got "${w}".`);
        break;
      }
      case "wren-hidden":
        // One name on a function: that optional parameter. Anything else is
        // the reason, for the reader.
        if (
          site === "member" &&
          words.length === 1 &&
          IDENT.test(checkedInvariant(words[0], "required words[0]"))
        )
          hiddenParams.add(checkedInvariant(words[0], "required words[0]"));
        else t.hidden = true;
        break;
      case "wren-name":
        if (words.length === 1 && IDENT.test(checkedInvariant(words[0], "required words[0]")))
          t.name = checkedInvariant(words[0], "required words[0]");
        else if (site === "member" && words.length === 2 && words.every((w) => IDENT.test(w)))
          paramNames.set(
            checkedInvariant(words[0], "required words[0]"),
            checkedInvariant(words[1], "required words[1]"),
          );
        else fail(`takes a Wren name, or a parameter's name and its Wren name.`);
        break;
      case "wren-type": {
        const eq = /^([A-Za-z_]\w*)\s*=\s*(.+)$/.exec(text);
        if (eq && site === "member")
          paramTypes.set(
            checkedInvariant(eq[1], "required eq[1]"),
            checkedInvariant(eq[2], "required eq[2]").trim(),
          );
        else if (text) t.type = text;
        else fail(`needs a type in the annotation notation ("List(of Num)", "Printable or Null").`);
        break;
      }
      case "wren-int":
      case "wren-text": {
        const params = name === "wren-int" ? intParams : textParams;
        if (!words.length) t[name === "wren-int" ? "int" : "text"] = true;
        else if (
          site === "member" &&
          words.length === 1 &&
          IDENT.test(checkedInvariant(words[0], "required words[0]"))
        )
          params.add(checkedInvariant(words[0], "required words[0]"));
        else fail(`takes nothing, or on a function one parameter's name.`);
        break;
      }
      case "wren-callback": {
        if (
          words.length !== 2 ||
          !IDENT.test(checkedInvariant(words[0], "required words[0]")) ||
          !IDENT.test(checkedInvariant(words[1], "required words[1]"))
        ) {
          fail(`takes a parameter's name and once | held | <member>, got "${text}".`);
          break;
        }
        const life = checkedInvariant(words[1], "required words[1]");
        callbacks.set(
          checkedInvariant(words[0], "required words[0]"),
          life === "once" || life === "held" ? { kind: life } : { kind: "member", member: life },
        );
        break;
      }
      case "wren-slot": {
        const keyed =
          words.length >= 2
            ? /^([A-Za-z_]\w*)=([A-Za-z_]\w*)$/.exec(
                checkedInvariant(words[1], "required words[1]"),
              )
            : null;
        if (
          words.length < 2 ||
          !IDENT.test(checkedInvariant(words[0], "required words[0]")) ||
          (!keyed && !IDENT.test(checkedInvariant(words[1], "required words[1]")))
        ) {
          fail(
            `takes a parameter's name, the slot's name (or key=listProperty) and a label, got "${text}".`,
          );
          break;
        }
        if (keyed) {
          slots.push({
            param: checkedInvariant(words[0], "required words[0]"),
            name: "",
            label: words.slice(2).join(" ") || "Page",
            keyed: {
              param: checkedInvariant(keyed[1], "required keyed[1]"),
              list: checkedInvariant(keyed[2], "required keyed[2]"),
            },
          });
          break;
        }
        const slotName = checkedInvariant(words[1], "required words[1]");
        if (slots.some((s) => s.name === slotName)) fail(`names the slot "${slotName}" twice.`);
        slots.push({
          param: checkedInvariant(words[0], "required words[0]"),
          name: slotName,
          label:
            words.slice(2).join(" ") ||
            checkedInvariant(slotName[0], "required slotName[0]").toUpperCase() + slotName.slice(1),
        });
        break;
      }
      case "wren-operator":
        operatorTags++;
        if (operatorTags > 1) fail(`is given twice.`);
        else if (text === "[]") t.operator = "[]";
        else
          fail(
            `takes "[]" (the subscript, object[index]), got "${text}"; no other operator is generated.`,
          );
        break;
      case "wren-template": {
        const tag: {
          default?: string;
          across?: { key: string; value: string };
          picks?: string;
          fills?: string;
        } = {};
        let bad = false;
        for (const word of words) {
          const m = /^(default|across|picks|fills)=([A-Za-z_]\w*)(?::([A-Za-z_][\w-]*))?$/.exec(
            word,
          );
          const [, key, member, value] = m ?? [];
          if (!key || !member || key in tag || (key === "across") !== (value !== undefined)) {
            bad = true;
            break;
          }
          if (key === "across")
            tag.across = { key: member, value: checkedInvariant(value, "value") };
          else tag[key as "default" | "picks" | "fills"] = member;
        }
        if (bad)
          fail(
            `takes default=<member> (the rows shown with no template), across=<setter>:<value> (the enum value that lays the rows out across) picks=<setter> (whether a row may be picked) and fills=<setter> (whether the rows share the list's length), each at most once, got "${text}".`,
          );
        else t.template = tag;
        break;
      }
      case "wren-exclusive-group":
      case "wren-design-outline": {
        const w = word();
        if (w) t[name === "wren-exclusive-group" ? "exclusiveGroup" : "designOutline"] = w;
        break;
      }
      case "wren-paint-surface": {
        const given = new Map<string, string>();
        let bad = false;
        for (const w of words) {
          const m = /^(event|painter|update)=([A-Za-z_]\w*)$/.exec(w);
          if (!m || given.has(checkedInvariant(m[1], "required m[1]"))) {
            bad = true;
            break;
          }
          given.set(
            checkedInvariant(m[1], "required m[1]"),
            checkedInvariant(m[2], "required m[2]"),
          );
        }
        if (
          bad ||
          given.has("event") !== given.has("painter") ||
          (given.has("update") && !given.has("event"))
        )
          fail(
            `takes nothing (it paints itself), or event=<Event> painter=<field> [update=<Event>] (a program paints it), got "${text}".`,
          );
        else
          t.paintSurface = {
            ...(given.has("event")
              ? { event: checkedInvariant(given.get("event"), 'required given.get("event")') }
              : {}),
            ...(given.has("painter")
              ? { painter: checkedInvariant(given.get("painter"), 'required given.get("painter")') }
              : {}),
            ...(given.has("update")
              ? { update: checkedInvariant(given.get("update"), 'required given.get("update")') }
              : {}),
          };
        break;
      }
      case "wren-spec": {
        const w = word();
        if (w) t.spec = w;
        break;
      }
      case "wren-editor":
        if (
          words.length === 1 &&
          /^[a-z][a-z0-9-]*$/.test(checkedInvariant(words[0], "required words[0]"))
        )
          t.editor = checkedInvariant(words[0], "required words[0]");
        else fail(`takes an editor id (lowercase words joined by -), got "${text}".`);
        break;
      case "wren-formula": {
        const formula: { -readonly [K in keyof FormulaTag]: FormulaTag[K] } = {};
        let bad = words.length > 2;
        for (const w of words) {
          const or = /^or=([A-Za-z_]\w*)$/.exec(w);
          if (or && formula.or === undefined)
            formula.or = checkedInvariant(or[1], "required or[1]");
          else if (IDENT.test(w) && formula.target === undefined && formula.or === undefined)
            formula.target = w;
          else bad = true;
        }
        if (bad)
          fail(
            `takes nothing, a row field the results go into, and/or or=<field> (the formula used when this one is empty), got "${text}".`,
          );
        else t.formula = formula;
        break;
      }
      case "wren-rows-from": {
        const w = word();
        if (w) t.rowsFrom = w;
        break;
      }
      case "wren-cell-template":
        if (words.length) fail(`takes no argument.`);
        else t.cellTemplate = true;
        break;
      case "wren-cells":
        if (words.length) fail(`takes no argument.`);
        else t.cells = true;
        break;
      case "wren-ts-only":
      case "wren-after-release": {
        const kind = name === "wren-ts-only" ? "ts-only" : "after-release";
        if (t.notInWren)
          fail(
            t.notInWren.kind === kind
              ? `is given twice.`
              : `contradicts @wren-${t.notInWren.kind}: a declaration is left out of Wren for one reason.`,
          );
        else if (!/^[A-Z].*\.$/s.test(text))
          fail(
            `takes the reason Wren does not have it, a sentence a program's author reads in Help (a capital first, a full stop last), got "${text}".`,
          );
        else t.notInWren = { kind, reason: text.replace(/\s+/g, " ") };
        break;
      }
      case "wren-tray-dispose": {
        const w = word();
        if (w) t.trayDispose = w;
        break;
      }
      case "wren-rows": {
        const dim = /^dim=([A-Za-z_]\w*)$/.exec(words[0] ?? "");
        if (words.length > 1 || (words.length === 1 && !dim))
          fail(
            `takes nothing, or dim=<field> (the row's boolean a designer sets on its sketched copies), got "${text}".`,
          );
        else t.rows = dim ? { dim: checkedInvariant(dim[1], "required dim[1]") } : {};
        break;
      }
      case "wren-role":
        if (text === "container") t.role = "container";
        else fail(`takes "container" (the designer's plain container), got "${text}".`);
        break;
      case "wren-placed": {
        const calls: PlacedCall[] = [];
        for (const w of words) {
          const m = /^([A-Za-z_]\w*)(?:=([^=,\s]+(?:,[^=,\s]+)*))?$/.exec(w);
          if (!m) {
            fail(`takes fluent calls, each name or name=arg[,arg…], got "${w}".`);
            break;
          }
          const args = m[2] === undefined ? [] : m[2].split(",");
          calls.push([
            checkedInvariant(m[1], "required m[1]"),
            ...args.map((a) => (/^-?\d+(?:\.\d+)?$/.test(a) ? Number(a) : a)),
          ]);
        }
        if (!words.length) fail(`needs at least one fluent call.`);
        t.placed = calls;
        break;
      }
      case "wren-event": {
        const w = word();
        if (w) t.event = w;
        break;
      }
      case "wren-coalesce": {
        // Nothing (every call merges), `field=value` (only calls whose
        // sample has it), `per=field` (only calls agreeing on it), or both.
        // A leading parameter name applies the rule to a block parameter.
        if (words[0] && IDENT.test(words[0]) && !words[0].includes("=")) {
          t.coalesceParam = words.shift();
        }
        const rule: { -readonly [K in keyof EventCoalesceTag]: EventCoalesceTag[K] } = {};
        for (const w of words) {
          const eq = /^([A-Za-z_]\w*)=([A-Za-z_]\w*)$/.exec(w);
          if (eq?.[1] === "per" && rule.per === undefined)
            rule.per = checkedInvariant(eq[2], "required eq[2]");
          else if (eq && eq[1] !== "per" && rule.when === undefined)
            rule.when = {
              field: checkedInvariant(eq[1], "required eq[1]"),
              equals: checkedInvariant(eq[2], "required eq[2]"),
            };
          else {
            fail(
              `takes nothing, a sample field and the value that merges (state=over), and/or per=<field> (per=id), got "${text}".`,
            );
            break;
          }
        }
        t.coalesce = rule;
        break;
      }
      case "wren-borrowed":
        t.borrowed = true;
        break;
      case "wren-hold":
        if (text === "key") t.hold = "key";
        else fail(`takes key, got "${text}".`);
        break;
      case "wren-local":
        if (words.length > 1 || (words[0] && !/^[a-z]\w*\.[a-z]\w*$/.test(words[0])))
          fail(
            `takes nothing, or the field and member the VM body also calls (source.cancelDrag).`,
          );
        else {
          t.local = true;
          if (words[0]) t.localThen = words[0];
        }
        break;
      case "wren-instance":
      case "wren-static":
      case "wren-value":
      case "wren-handle":
      case "wren-nowait":
        if (words.length) fail(`takes no argument.`);
        else
          t[name.slice(5) as "instance" | "static" | "value" | "handle" | "nowait" | "local"] =
            true;
        break;
      case "wren-reads":
      case "wren-control":
      case "wren-category":
      case "wren-container":
      case "wren-design":
      case "wren-default":
      case "wren-tray":
        t[
          name.slice(5) as
            | "reads"
            | "control"
            | "category"
            | "container"
            | "design"
            | "default"
            | "tray"
        ] = text;
        break;
    }
  }
  if (t.value && t.handle) errors.push(`${where}: @wren-value and @wren-handle contradict.`);
  if (t.instance && t.static) errors.push(`${where}: @wren-instance and @wren-static contradict.`);
  if (t.notInWren && t.hidden)
    errors.push(
      `${where}: @wren-${t.notInWren.kind} and @wren-hidden contradict: a declaration is left out of Wren for one reason.`,
    );
  // After every tag is read, so their order cannot change the answer.
  if (t.operator) {
    for (const [tag, has, why] of OPERATOR_CONFLICTS)
      if (has(t))
        errors.push(`${where}: @wren-operator [] cannot be combined with @${tag}: ${why}.`);
    if (slots.length)
      errors.push(
        `${where}: @wren-operator [] cannot be combined with @wren-slot: a subscript is not a designer slot.`,
      );
    if (callbacks.size)
      errors.push(
        `${where}: @wren-operator [] cannot be combined with @wren-callback: a subscript's index is not a block.`,
      );
  }
  return {
    tags: {
      ...t,
      hidden: t.hidden ?? false,
      hiddenParams,
      paramNames,
      paramTypes,
      instance: t.instance ?? false,
      static: t.static ?? false,
      value: t.value ?? false,
      handle: t.handle ?? false,
      int: t.int ?? false,
      intParams,
      text: t.text ?? false,
      textParams,
      callbacks,
      slots,
      nowait: t.nowait ?? false,
      local: t.local ?? false,
      ...(t.localThen !== undefined ? { localThen: t.localThen } : {}),
      ...(t.tray !== undefined ? { tray: t.tray } : {}),
      ...(t.template !== undefined ? { template: t.template } : {}),
    },
    errors,
  };
}
