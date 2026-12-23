// The generator's intermediate representation: what program.ts reads out of
// the TypeScript source and emit-ts.ts writes as descriptor modules and
// typed host adapters. Plain data, no compiler objects, so it can be printed
// (`--explain`) and tested.

import type { EventCoalesceTag, FormulaTag, PaintSurfaceTag } from "./tags.ts";

/** A wire type: the `t.*` vocabulary (sdk/wren/bindings/types.ts). */
export type TypeIR = {
  readonly optional?: boolean;
  /** Optional as `T | null` with no undefined: the API takes null, not absent. */
  readonly nullable?: boolean;
  /** A nullable parameter TypeScript may also leave out (`?`, a default):
   *  the null a shorter overload sends for it is its default. */
  readonly absentOk?: boolean;
  /** The class's type parameter this is (a sample's `source` is its `T`);
   *  the rest of the type is its bound, what crosses the wire. */
  readonly param?: string;
} & (
  | {
      readonly k: "string" | "int" | "num" | "bool" | "any" | "void" | "text" | "path";
      /** The only values TypeScript takes (`"inherit"`, `1 | 2 | … | 6`):
       *  the adapter narrows to them, failing with the list. */
      readonly literals?: readonly (string | number)[];
      /** A template-literal string (`px-${string}`): the text it must start
       *  with; the adapter checks it. */
      readonly prefix?: string;
      /** `any` on the wire that follows changes to this (a VM rule's
       *  `bind`/`each` argument): `t.follows`, for the editor's types. */
      readonly follows?: TypeIR;
      /** With `follows`: the value itself is taken too (a list's
       *  `items(source)` reads a bare List as well as a cell holding one). */
      readonly orValue?: true;
      /** `any` on the wire that must be a std/signal Signal holding this (a
       *  `link` argument: a cell that can be written back): `t.cell`. */
      readonly cell?: TypeIR;
    }
  /** Raw bytes; `native` is the shape the TypeScript API speaks. */
  | { readonly k: "bytes"; readonly native: "Uint8Array" | "Blob" | "ArrayBuffer" }
  | { readonly k: "enum"; readonly options: readonly string[] }
  | { readonly k: "list"; readonly of: TypeIR }
  | {
      readonly k: "record";
      readonly fields: readonly FieldIR[];
      /** Its TypeScript name (an interface or type alias): the record's
       *  name in Wren's notation (T9, `record MessageBoxOptions { … }`). */
      readonly name?: string;
      /** A named union of object types a member takes (`PropertySpec`): the
       *  variants' fields merged; the adapter hands TypeScript the union
       *  type `ts` from `file`. */
      readonly union?: { readonly ts: string; readonly file: string };
    }
  /** A Map from String keys to one scalar type (`Record<string, string>`). */
  | { readonly k: "map"; readonly of: TypeIR }
  /** A generated class: `value` crosses as its fields, `handle` as an id. */
  | {
      readonly k: "value" | "handle";
      readonly cls: string;
      /** Named, not imported (`classRef`): a sample's `source`, whose
       *  class imports the sample. */
      readonly byName?: true;
    }
  | { readonly k: "fn"; readonly params: readonly ParamIR[]; readonly coalesce?: EventCoalesceTag }
  /** The record a field is in, again (`TreeNode.children`): a Map checked
   *  at its top level only, and revived by the adapter as the TypeScript
   *  type `ts` from `file` (plain data: its nulls dropped, all the way down). */
  | { readonly k: "self"; readonly ts: string; readonly file: string }
  /** Alternatives of different Wren classes (`number | Length`). */
  | { readonly k: "oneOf"; readonly of: readonly TypeIR[] }
);

/** What the embedder supplies for a parameter or field the script never
 *  passes (sdk/wren/bindings/define.ts `Caller`). */
export type ContextIR = "window" | "signal" | "program" | "app" | "environment" | "drawing";

export interface FieldIR {
  /** The Wren (and wire) name. */
  readonly name: string;
  /** The TypeScript property name. */
  readonly tsName: string;
  readonly type: TypeIR;
  readonly description: string;
  /** `@wren-formula`: a spec's String field a designer evaluates per item. */
  readonly formula?: FormulaTag;
  /** `@wren-rows-from`: the value of this spec field under which the rows
   *  come from Items. */
  readonly rowsFrom?: string;
  /** `@wren-cell-template`: a spec's boolean field saying its entry (a
   *  column) has a designed cell template. */
  readonly cellTemplate?: true;
}

export interface ParamIR {
  readonly name: string;
  readonly tsName: string;
  readonly type: TypeIR;
  /** Filled in from the caller, never crosses. */
  readonly context?: ContextIR;
  /** An options object whose fields include ones the caller fills in. */
  readonly contextFields?: readonly { readonly tsName: string; readonly context: ContextIR }[];
  /** Absent from the Wren signature (`@wren-hidden <param>`): the TS
   *  function gets undefined. */
  readonly hidden?: boolean;
  /** A TypeScript rest parameter: Wren passes one item or a List, the
   *  adapter spreads it. */
  readonly rest?: boolean;
  /** `@wren-callback`: when a block parameter's reference is released. */
  readonly lifetime?:
    | { readonly kind: "once" | "held" }
    | { readonly kind: "member"; readonly member: string };
}

/** One `@wren-spec`: its stored key, the method that takes it, its editor
 *  and its JSON default (the method's `@wren-default`). */
export interface SpecIR {
  readonly key: string;
  readonly member: string;
  readonly editor?: string;
  readonly default?: string;
}

export interface DocIR {
  /** One line: the member's first sentence. */
  readonly description: string;
  /** Markdown after it: more prose, then `@example` fences. */
  readonly docs: string;
}

/** A static function of a service, or a static of a class. */
export interface FunctionIR extends DocIR {
  readonly name: string;
  readonly tsName: string;
  readonly params: readonly ParamIR[];
  readonly returns: TypeIR;
  /** The TS function returns a Promise the fiber waits on. */
  readonly async: boolean;
  /** A module function merged into its module's class as a static: the host
   *  calls it as `M.fn`, not `M.Class.fn`. */
  readonly moduleFunction?: boolean;
  /** No TypeScript function: `on<Name>Change` over the bus property `M.<busChange>`
   *  (subscribed until the caller's signal ends; the bootstrap call skipped). */
  readonly busChange?: string;
}

export interface MethodIR extends FunctionIR {
  /** Returns `this` in TypeScript: the Wren method returns its receiver
   *  (nothing crosses back), so a chain reads the same in both. */
  readonly fluent?: boolean;
  /** Answered in the VM: `bind<Stem>(signal)` follows a std/signal value
   *  through the fluent `setter` it calls in TypeScript; `each` keeps a
   *  container's children one per item of a list. */
  readonly vm?:
    | { readonly kind: "bind"; readonly setter: string; readonly negate?: boolean }
    | { readonly kind: "each" }
    /** `cells(column) {|item, index| … }`: a `@wren-cells` class's cells
     *  of one column, one widget per item of its `@wren-rows` (std/signal's
     *  `cells_`), built while the table shows the item's row. */
    | { readonly kind: "cells" }
    /** `items(source) {|item, index| … }`: a list with the on-request rows
     *  API keeps one row per item of a list, kept by identity (std/signal's
     *  `rows_`). With `default` (a class that declares the rows API and its
     *  own `@wren-template default=<render>`) the block is optional: one
     *  member with no block renders each item's text, as `itemsDefault`
     *  does. */
    | {
        readonly kind: "items";
        readonly default?: { readonly render: string; readonly alignment: boolean };
        /** `@wren-rows`: the rows are values handed whole to this setter
         *  (std/signal's `valueRows_`), not widgets built on request. */
        readonly values?: string;
      }
    /** `items(source)` with no block: the rows a `@wren-template
     *  default=<render>` class shows for an item given no row of its own
     *  (`render(item.toString)`). With `alignment`, an ancestor's own
     *  one-argument `items` (Widget's alignment) still takes a String. */
    | { readonly kind: "itemsDefault"; readonly render: string; readonly alignment: boolean }
    /** `linkSelectedItem(cell)` / `bindSelectedItem(source)`: the picked
     *  row's item, through std/signal's `pick_`. */
    | { readonly kind: "selectedItem"; readonly mode: "link" | "bind" }
    | {
        readonly kind: "link";
        readonly setter: string;
        readonly getter: string;
        readonly live: string;
      };
  /** The page is told, never asked: the call is a one-way post (a property
   *  setter, a `@wren-nowait` member), so the fiber does not park on it. */
  readonly nowait?: boolean;
  /** Wren statements the VM runs after the fluent host call (the bindings'
   *  `after`): VM state that follows it (a list's pick made in code). */
  readonly after?: string;
  /** Its own type parameters (`each(of T)`), named by `param` in its
   *  params' types. */
  readonly typeParams?: readonly { readonly name: string; readonly bound?: string }[];
}

export interface PropIR extends DocIR {
  readonly name: string;
  readonly tsName: string;
  readonly type: TypeIR;
  readonly readOnly: boolean;
  /** A zero-argument TypeScript method read as a Wren getter (`toString()`). */
  readonly viaMethod?: boolean;
  /** Answered in the VM over std/signal (`selectedItem`: the item whose
   *  row is picked, through `pick_`); nothing of the host's backs it. */
  readonly vm?: { readonly kind: "selectedItem" };
  /** Sugar over the class's own methods, answered in the VM: the getter
   *  calls `get` (a reader: `text()`, `isDisabled()`), the setter calls the
   *  one-parameter fluent method `set` (`text(value)`). Nothing extra
   *  crosses the wire. `live` names the event that reports the value
   *  changing (a slider's Input): a computed that reads it follows it. */
  /** `@wren-design` / `@wren-default` on the setter: a designer's
   *  Properties row (the tag's text refines it), and the value a new control
   *  starts with when the probe cannot read one (`NAME`: the control's name;
   *  `auto`: the row's default depends on the control's other rows, so a
   *  designer derives it — `DesignRow.derived`). */
  readonly design?: {
    /** `@wren-design` is present: a row wherever the property is inherited. */
    readonly row: boolean;
    readonly tag: string;
    readonly default?: string;
  };
  /** What reading the property gives back, when narrower than what its
   *  setter takes (`type`): a sugar property's reader's result (a Label's
   *  text takes runs and reads back a String). */
  readonly reads?: TypeIR;
  readonly sugar?: {
    readonly get: string;
    readonly set: string | null;
    readonly live?: string;
    /** The class's `bind<Stem>` for this property: a Signal, Computed or
     *  Fn assigned to it binds instead of setting (F16 § 2.1). */
    readonly bind?: string;
  };
}

/** An `on<Stem>(handler)` hook: the event `Stem`, delivering one `e`. */
export interface EventIR extends DocIR {
  /** The Wren event name (`Click`); its block method is `onClick(fn)`. */
  readonly name: string;
  /** The TypeScript hook (`onClick`). */
  readonly tsName: string;
  /** The value class `e` is: the hook's sample interface, or one the
   *  generator made from its scalar parameters. */
  readonly sample: string;
  /** The handler's TypeScript parameters, in order; one object parameter
   *  is the sample itself (`spread: false`), scalars are its fields. */
  readonly params: readonly { readonly name: string; readonly type: TypeIR }[];
  readonly spread: boolean;
  /** The hook's parameters after the handler that the caller supplies
   *  (`onPaint(handler, drawing?)`): passed from the subscribing program,
   *  in order; null for one left out (undefined). */
  readonly context?: readonly (ContextIR | null)[];
  /** `@wren-design` on the hook: a designer's Events row. */
  readonly design?: boolean;
  /** `@wren-coalesce` on the hook: a flood of it merges while a block's
   *  call waits (EventDesc.coalesce). */
  readonly coalesce?: EventCoalesceTag;
  /** Its sample is valid only during the current host call's interpret. */
  readonly borrowed?: boolean;
  /** The host awaits its handlers (EventDesc.awaited): the handler may
   *  return a Promise, and it is not an input event the kernel answers. */
  readonly awaited?: boolean;
  readonly hold?: "key";
}

export interface ConstantIR extends DocIR {
  readonly name: string;
  readonly tsName: string;
  readonly value: string | number | boolean;
}

/** A `@wren-slot`: a Widget parameter of the constructor (its index) or of a
 *  one-widget fluent setter (its name) a designer fills with a container. */
export interface SlotIR {
  readonly name: string;
  readonly label: string;
  readonly via:
    /** `param`: the argument's name — also the public field a made widget
     *  keeps it in (SplitView's `paneA`), how a widget built in code finds it. */
    | { readonly kind: "constructor"; readonly index: number; readonly param: string }
    | { readonly kind: "setter"; readonly member: string }
    | {
        readonly kind: "keyed";
        readonly member: string;
        readonly keyIndex: number;
        readonly widgetIndex: number;
        /** The list property whose values name the slots. */
        readonly list: string;
      };
}

export interface ClassIR extends DocIR {
  /** The Wren class name (global: the host registers classes by name). */
  readonly name: string;
  /** The TypeScript name, for the adapter's `import`. */
  readonly tsName: string;
  readonly kind: "value" | "handle";
  /** A TypeScript class (a value is revived as one), or an interface. */
  readonly declaration: "class" | "interface";
  /** Repo-relative TypeScript file it was generated from. */
  readonly file: string;
  /** The Wren module (module-path.ts). */
  readonly module: string;
  /** A value's fields, or a handle's read-only data. */
  readonly fields: readonly FieldIR[];
  /** A value class's record twin (a record of its name, T9b): its keys and
   *  the required ones. Set while the records are checked. */
  readonly twinRecord?: { readonly keys: readonly string[]; readonly required: readonly string[] };
  /** Type parameters (`PressSample(of T as Widget)`): the editor's, never
   *  the wire's. */
  readonly typeParams?: readonly { readonly name: string; readonly bound?: string }[];
  /** `@wren-control`: a widget a designer places (Wrench's Toolbox). */
  readonly control?: {
    /** The tag's text: `icon=<glyph> size=WxH min=WxH`. */
    readonly spec: string;
    /** `@wren-category`: the Toolbox group. */
    readonly category: string;
    /** `@wren-container`: other controls are placed in it; `flow` lays them out. */
    readonly container?: "place" | "flow";
    /** `@wren-container flow row|column [own]`: the direction, and whether
     *  the widget lays its children out itself (a Toolbar) rather than by
     *  Row/Column properties the designer edits. */
    readonly flow?: { readonly direction: "row" | "column"; readonly own: boolean };
    /** `@wren-container flow=<row> [columns=<row>] [rowSizes=<row>]`: a
     *  placed container its own rows can make flow (a Box). */
    readonly flowBy?: {
      readonly direction: string;
      readonly columns?: string;
      readonly rowSizes?: string;
    };
    /** `@wren-slot`s: named child containers, in declaration order. */
    readonly slots?: readonly SlotIR[];
  };
  /** `@wren-template` on the hook that asks for rows: a designer's row
   *  template fills the rows (`default`: the member whose rows show with no
   *  template; `across`: the enum setter and value that lay the rows out
   *  across; `picks`: the boolean setter saying a row may be picked;
   *  `fills`: the boolean setter saying the rows share the list's length).
   *  A subclass inherits each field it does not give itself. */
  readonly template?: {
    readonly default?: string;
    readonly across?: { readonly key: string; readonly value: string };
    readonly picks?: string;
    readonly fills?: string;
  };
  /** `@wren-exclusive-group <setter>`: the fluent one-string member that
   *  names the set of exclusive options a control is in. A subclass
   *  inherits it. */
  readonly exclusiveGroup?: string;
  /** `@wren-paint-surface`: the control shows a picture, painted by a
   *  program in `event` (drawing with the sample's `painter`) or by itself.
   *  A subclass inherits it; a private ancestor's folds into its subclass. */
  readonly paintSurface?: PaintSurfaceTag;
  /** `@wren-placed`: the fluent calls a control gets in a fixed box on a
   *  form, in order. A subclass inherits them (its own list replaces them). */
  readonly placed?: readonly (readonly [string, ...(string | number)[]])[];
  /** `@wren-design-outline <reader>`: falsy means the control shows nothing
   *  of itself, and a designer outlines it. A subclass inherits it. */
  readonly designOutline?: string;
  /** `@wren-role container`: the designer's one plain container. Not inherited. */
  readonly role?: "container";
  /** `@wren-spec`s: structured design properties, each handed whole to a
   *  fluent method of one record (the record's fields are the schema). A
   *  subclass inherits them. */
  readonly specs?: readonly SpecIR[];
  /** `@wren-rows`: the fluent setter `items` hands its row values to. A
   *  subclass inherits it. */
  readonly rowsSetter?: string;
  /** `@wren-rows dim=<field>`: the row's boolean a designer's sketched
   *  copies set. */
  readonly rowsDim?: string;
  /** `@wren-cells`: the hook asking for a cell (`onCellNeeded`) takes a
   *  designer's cell templates; `cells(column, render)` builds them. A
   *  subclass inherits it. */
  readonly cells?: true;
  /** `@wren-tray`: a non-visual class Wrench's component tray holds an
   *  instance of (F16 § 4); the tag's text names its glyph (`icon=clock`). */
  readonly tray?: { readonly spec: string };
  /** `@wren-tray-dispose <member>`: the instance method, taking nothing,
   *  that lets a tray item go when its form unloads (a Timer's `cancel`). */
  readonly trayDispose?: string;
  /** An override the superclass generates (`Radio.checked`) whose own
   *  `@wren-design`/`@wren-default` refine that row for this class, by
   *  member name. */
  readonly designOverrides?: ReadonlyMap<
    string,
    { readonly tag: string; readonly default?: string; readonly description: string }
  >;
  /** A value's `@wren-local` methods (`preventDefault()`): calling one
   *  records it in the VM, and the embedder reads `<name>Called_` after
   *  the handler ran (a worker VM cannot answer an event synchronously). */
  readonly flags?: readonly {
    readonly name: string;
    readonly description: string;
    /** `<field>.<method>` the VM body also calls (`@wren-local source.cancelDrag`). */
    readonly alsoCalls?: string;
  }[];
  readonly props: readonly PropIR[];
  readonly methods: readonly MethodIR[];
  readonly statics: readonly FunctionIR[];
  /** A value's static getters (`static get accent()` → `Color.accent`). */
  readonly staticProps: readonly PropIR[];
  /** A value's host constructor (a public TS constructor), if any; for a
   *  handle, the constructor a script calls (`Button.new("OK")`), run on
   *  the host, whose instance becomes the script's handle. */
  readonly constructor: FunctionIR | null;
  /** The nearest generated superclass (its Wren name), or null. */
  readonly extends: string | null;
  /** A handle's events (`on<Stem>` hooks). */
  readonly events: readonly EventIR[];
  /** A value class the generator made (an event's scalar parameters): no
   *  TypeScript declaration backs it. */
  readonly synthesized?: boolean;
  /** A value over a union of object types (`Length`): its Map is one of the
   *  variants, so the adapter hands it to TypeScript as the union. */
  readonly union?: boolean;
}

export interface ServiceIR extends DocIR {
  readonly name: string;
  readonly functions: readonly FunctionIR[];
  readonly constants: readonly ConstantIR[];
  /** Exported bus properties (`BusProperty<T>`, sdk/system/bus.ts): each a
   *  read-only static property, with an `on<Name>Change` function among
   *  `functions` (its `busChange`). */
  readonly props: readonly ServicePropIR[];
}

/** A service's bus property: read through the TypeScript property's `get()`. */
export interface ServicePropIR extends DocIR {
  readonly name: string;
  readonly tsName: string;
  readonly type: TypeIR;
  /** An app service's bus property: its topic and initial value (JSON), as
   *  its declaration `property(topic, initial)` writes them. The adapter
   *  reads the topic's cell itself, so reading it never loads the app. */
  readonly bus?: { readonly topic: string; readonly initial: string };
}

/** One tagged TypeScript module and what it generates. */
export interface ModuleIR {
  /** Repo-relative path. */
  readonly file: string;
  readonly module: string;
  /** The static class its functions and constants form (`@wren-service X`),
   *  or null when it exports only classes. */
  readonly service: ServiceIR | null;
  /** `@wren-thread vm`: the host side runs in the VM's own thread. */
  readonly thread?: "vm";
  /** An app's own service (`apps/<id>/wren.ts`): the app id. Its host
   *  adapter reaches the app at run time through the app's instance
   *  (`wrenService`), never by importing it. */
  readonly app?: string;
  /** Classes declared in this module (exported, or reached through a type). */
  readonly classes: readonly ClassIR[];
}

/** A public declaration left out of Wren (`@wren-ts-only` /
 *  `@wren-after-release`), and why. Help's API Reference shows the reason
 *  on the declaration's Wren page. */
export interface LeftOutIR {
  /** `Name` (a module export, a class) or `Class.member` (a member, a
   *  field of a value interface; `Class.constructor`), named where it is
   *  declared. */
  readonly key: string;
  readonly kind: "ts-only" | "after-release";
  readonly reason: string;
  /** The repo-relative file that declares it. */
  readonly file: string;
}

export interface ProgramIR {
  readonly modules: readonly ModuleIR[];
  /** Every declaration the tags leave out of Wren, by key. */
  readonly leftOut: readonly LeftOutIR[];
}

/** Every class of the program, by Wren name. */
export function classesByName(program: ProgramIR): Map<string, ClassIR> {
  const out = new Map<string, ClassIR>();
  for (const m of program.modules) for (const c of m.classes) out.set(c.name, c);
  return out;
}
