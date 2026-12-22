import { propertyAt } from "../../std/record.ts";
// The four definers and the implementation contract they infer
// (docs/superpowers/plans/2026-09-23-wren-bindings-generation.md §5.1).
//
//   defineService — static members (VFS, Clipboard, Dialog, Timer…)
//   defineClass   — instance proxies over an opaque id (TimerHandle, controls)
//   defineValue   — plain-data shapes that cross as a Map (Date, Event…); a
//                   value may have host-backed statics (`Date.now()`)
//   defineEvent   — a bus topic and its payload
//
// A descriptor is a plain value: emit-wren.ts turns it into Wren source,
// dispatch.ts into the host method table, signatures.ts into the committed
// snapshot, model.ts into Help's member lists and Scribe's completions.
// `implement()` checks a host implementation against it member by member —
// a missing member, a wrong value type, a wrong return type, an event fired
// with the wrong fields or a setter on a read-only prop fails the typecheck
// (sdk/wren/bindings/impl.typecheck.ts pins each case).
//
// Where a member runs. Most members are answered by the HOST (a host call,
// dispatched from the descriptor). A member given a `wren` body is answered
// in the VM instead: a value's constructor or a copy (`Font.withBold`), a
// method that only rearranges VM state (`PrintDocument.line`), a lifecycle
// written in Wren (a Wrench form's `show()`). It is declared all the same,
// so Help, completions, the snapshot and the lint see it; it just has no
// host implementation. A `designOnly` prop exists only for a designer's
// Properties grid (a Wrench form's BorderStyle): no Wren member at all. An
// `internal` member (its name ends in `_`) is emitted and dispatched but
// never documented: the plumbing a fragment's Wren calls.
//
// Pure and DOM-free. A descriptor module must never import its `.host.ts`.

import type { Window } from "../../gui/toolkit.ts";
import type { Program } from "../../system/program/internal/program.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import type { DrawingThread } from "../../platform/drawing/thread.ts";
import type { ProgramContext } from "../../std/program-context.ts";
import type { ArgsOf, HostOf, Params, WrenType } from "./types.ts";

/** Empty descriptor key set: an identity in member-record intersections. */
type NoMembers = Record<never, never>;

type Awaitable<T> = T | Promise<T>;

/** Who is calling a host member: supplied by the embedder per call (the
 *  binding context), never by the script. A TypeScript API takes these as
 *  ordinary parameters (a dialog's `parent`, a timer's `signal`); the
 *  generated adapter fills them in from here. */
export interface Caller {
  /** The window the calling program works in: a dialog sheets onto it.
   *  null for a program with none (a droplet): a centered screen modal. */
  readonly window: Window | null;
  /** Aborted when the calling program ends (its VM is disposed, or the
   *  Wrench form whose code made the call unloads): timers stop, event
   *  subscriptions drop. */
  readonly signal: AbortSignal;
  /** The calling program itself (its title, its folder, ending it). */
  readonly program: Program;
  /** The app identity of this program, for windows it creates without an owner. */
  readonly app?: ProgramContext;
  /** The desktop a floating surface (a Surface, an Overlay, a Popover) opens
   *  on, and whose window host shows the windows the program builds
   *  (`Window.show`): the shell's, unless the embedder supplies another. */
  readonly environment: UiEnvironment;
  /** Where the calling program draws: its VM's thread (a worker VM), which
   *  a Canvas hands its surface to for the Paint event's painter. Absent for
   *  a program that cannot draw (a main-thread VM). */
  readonly drawing?: DrawingThread | null;
}

/** Where a member is answered: the host, the VM (a `wren` body), or only
 *  a designer (no Wren member). */
export type Where = "host" | "vm" | "design";

// ── Design metadata (a designer's Properties grid) ───────────────────────

/** The editor a Properties row uses. Derived from the prop's type when a
 *  descriptor does not say (designRow in model.ts). */
export type DesignRow =
  | "text"
  | "multiline"
  | "number"
  | "boolean"
  | "enum"
  | "color"
  | "readonly"
  | "font"
  | "insets"
  | "list"
  | "path"
  | "dockLayout";

/** A stored design value. */
export type DesignValue = string | number | boolean | null;

/** Properties-grid metadata next to the runtime type, so the grid and the
 *  generated setter's checks cannot disagree (plan §5.1). */
export interface PropDesign {
  /** The row's label (`Text`, `(Name)`, `BackColor`). */
  readonly label: string;
  readonly row?: DesignRow;
  /** The row's description, when it says more (or less) than the member's. */
  readonly description?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** An enum's options as the grid names them (`0 - Left Justify`); the
   *  values are the type's options. */
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** A boolean only one object of the type may hold: setting it true on one
   *  clears it on the others — everywhere (`true`), or in the same container. */
  readonly exclusive?: true | "container";
  /** The stored value a new object starts with, or how its name makes it
   *  (`NAME`: a Label's text starts as its name). */
  readonly default?: DesignValue | typeof NAME;
}

/** A design default: the object's name. */
export const NAME = Symbol("the object's name");

// ── Members ──────────────────────────────────────────────────────────────

/** A prop answered in the VM: Wren statements for the getter (it must
 *  `return`), and for the setter (`value` is the new value). */
export interface VmProp {
  readonly get: string;
  readonly set?: string;
}

export interface PropDesc<
  T extends WrenType = WrenType,
  RO extends boolean = boolean,
  W extends Where = Where,
> {
  readonly kind: "prop";
  readonly type: T;
  readonly readOnly: RO;
  readonly description: string;
  readonly where: W;
  readonly wren?: VmProp;
  readonly design?: PropDesign;
  readonly internal?: boolean;
  /** Markdown after the one-line description: prose and examples. */
  readonly docs?: string;
  /** The class's `bind<Stem>` for this property: assigning a Signal,
   *  Computed or Fn binds it, so the setter also takes those (its typed
   *  head says so). */
  readonly bind?: string;
  /** What reading the property gives back, when narrower than `type` (what
   *  the setter takes): the reader's result. A read is typed by it. */
  readonly reads?: WrenType;
}

export interface MethodDesc<
  P extends Params = Params,
  R extends WrenType = WrenType,
  W extends "host" | "vm" = "host" | "vm",
> {
  readonly kind: "method";
  /** Declaration order is Wren's parameter order. Trailing optionals become
   *  shorter arity overloads (Wren dispatches on name + arity, never type). */
  readonly params: P;
  readonly returns: R;
  readonly description: string;
  readonly where: W;
  /** VM members: Wren statements run after the parameters are checked. */
  readonly wren?: string;
  readonly internal?: boolean;
  /** Markdown after the one-line description: prose and examples. */
  readonly docs?: string;
  /** A host method whose TypeScript returns `this`: the Wren method returns
   *  its receiver, so a chain reads the same in both (nothing crosses back). */
  readonly fluent?: boolean;
  /** A generic method's own type parameters (`each(of T)`), named by its
   *  params' `t.typeParam`s: bound at a call from what it is given. */
  readonly typeParams?: readonly TypeParamDesc[];
  /** A one-way post: the page is told and never answers, so the calling
   *  fiber does not park (a setter; a `@wren-nowait` member). A failure
   *  is reported asynchronously, by member name. */
  readonly nowait?: boolean;
  /** A fluent host method's VM half: Wren statements run after the host
   *  call (its parameters in scope), before the receiver is returned. For
   *  state the VM keeps beside the host's that the call changes (a list's
   *  pick made in code, which no event reports). */
  readonly after?: string;
}

/** A constructor. Each entry is one arity: a constructor cannot delegate to
 *  another, so a trailing optional becomes a local `var` holding null (or
 *  its default) in the shorter one. A VM constructor runs Wren; a value's
 *  HOST constructor sends its params to the host, which answers the new
 *  value's fields (a generated value class over a TypeScript class). */
export interface CtorDesc<P extends Params = Params, W extends "host" | "vm" = "host" | "vm"> {
  readonly kind: "ctor";
  readonly params: P;
  readonly description: string;
  readonly where: W;
  /** Wren statements. A value's VM constructor without one stores its
   *  params as the fields of the same names. */
  readonly wren?: string;
  /** Markdown after the one-line description: prose and examples. */
  readonly docs?: string;
}

export interface EventDesc<A extends Params = Params, Awaited extends boolean = boolean> {
  readonly kind: "event";
  /** The fields a handler's block receives, in parameter order. */
  readonly args: A;
  readonly description: string;
  readonly docs?: string;
  /** Whether code can give it a block (`on<Event>(fn)`). A Wrench form's
   *  Load has run by the time code could. */
  readonly subscribable: boolean;
  /** A flood of it merges (`@wren-coalesce`): a block's call still waiting
   *  to run takes a newer one's arguments instead of running twice. */
  readonly coalesce?: EventCoalesce;
  /** A sample borrowed from the current host call must run before that
   *  interpret settles (for example a Painter's frame). */
  readonly borrowed?: boolean;
  /** The host waits for its blocks to finish (a Form's Load): the hook's
   *  handler may return a Promise, and the bindings settle the one a fire
   *  gives once every block it reached has run (rejected when one failed).
   *  A fire inside a parked host call answers that call early with its
   *  blocks, as a borrowed one does, so a call that awaits it cannot wait
   *  for itself. */
  readonly awaited?: Awaited;
  readonly hold?: "key";
}

/** Which of an event's calls merge while one waits: every one (`{}`);
 *  with `when`, only those whose sample's `field` is `equals` (DragOver's
 *  "over" moves, never an enter or a leave); with `per`, only those whose
 *  samples agree on that field (a bubbling Resize's widget `id`). A call
 *  merges only into the same block's latest waiting call, so the calls that
 *  do not merge keep their order. */
export interface EventCoalesce {
  readonly when?: { readonly field: string; readonly equals: string };
  readonly per?: string;
}

export interface ConstDesc {
  readonly kind: "const";
  /** The Wren value (a literal). */
  readonly value: string | number | boolean | null;
  readonly description: string;
}

type PropOptions = {
  readonly readOnly?: boolean;
  readonly wren?: VmProp;
  readonly designOnly?: boolean;
  readonly design?: PropDesign;
  readonly internal?: boolean;
  readonly docs?: string;
  readonly bind?: string;
  readonly reads?: WrenType;
};

type PropWhere<O> = O extends { readonly wren: VmProp }
  ? "vm"
  : O extends { readonly designOnly: true }
    ? "design"
    : "host";

export function prop<T extends WrenType, const O extends PropOptions = NoMembers>(
  type: T,
  description: string,
  options?: O,
): PropDesc<T, O extends { readonly readOnly: true } ? true : false, PropWhere<O>> {
  const where: Where = options?.wren ? "vm" : options?.designOnly ? "design" : "host";
  return {
    kind: "prop",
    type,
    readOnly: (options?.readOnly ?? false) as never,
    description,
    where: where as never,
    ...(options?.wren ? { wren: options.wren } : {}),
    ...(options?.design ? { design: options.design } : {}),
    ...(options?.internal ? { internal: true } : {}),
    ...(options?.docs ? { docs: options.docs } : {}),
    ...(options?.bind ? { bind: options.bind } : {}),
    ...(options?.reads ? { reads: options.reads } : {}),
  };
}

type MethodOptions = {
  readonly wren?: string;
  readonly internal?: boolean;
  readonly docs?: string;
  readonly fluent?: boolean;
  readonly typeParams?: readonly TypeParamDesc[];
  readonly nowait?: boolean;
  readonly after?: string;
};

export function method<
  const P extends Params,
  R extends WrenType,
  const O extends MethodOptions = NoMembers,
>(
  params: P,
  returns: R,
  description: string,
  options?: O,
): MethodDesc<P, R, O extends { readonly wren: string } ? "vm" : "host"> {
  return {
    kind: "method",
    params,
    returns,
    description,
    where: (options?.wren !== undefined ? "vm" : "host") as never,
    ...(options?.wren !== undefined ? { wren: options.wren } : {}),
    ...(options?.internal ? { internal: true } : {}),
    ...(options?.docs ? { docs: options.docs } : {}),
    ...(options?.fluent ? { fluent: true } : {}),
    ...(options?.typeParams?.length ? { typeParams: options.typeParams } : {}),
    ...(options?.nowait ? { nowait: true } : {}),
    ...(options?.after ? { after: options.after } : {}),
  };
}

export function ctor<const P extends Params, const O extends CtorOptions = NoMembers>(
  params: P,
  description: string,
  options?: O,
): CtorDesc<P, O extends { readonly host: true } ? "host" : "vm"> {
  return {
    kind: "ctor",
    params,
    description,
    where: (options?.host ? "host" : "vm") as never,
    ...(options?.wren !== undefined ? { wren: options.wren } : {}),
    ...(options?.docs ? { docs: options.docs } : {}),
  };
}

type CtorOptions = {
  readonly wren?: string;
  /** Answered by the host (a value's constructor over a TypeScript class). */
  readonly host?: boolean;
  readonly docs?: string;
};

interface EventOptions {
  readonly subscribable?: boolean;
  readonly docs?: string;
  readonly coalesce?: EventCoalesce;
  readonly borrowed?: boolean;
  readonly awaited?: boolean;
  readonly hold?: "key";
}

export function event<const A extends Params>(
  args: A,
  description: string,
  options?: EventOptions & { readonly awaited?: false },
): EventDesc<A, false>;
export function event<const A extends Params>(
  args: A,
  description: string,
  options: EventOptions & { readonly awaited: true },
): EventDesc<A, true>;
export function event<const A extends Params>(
  args: A,
  description: string,
  options: EventOptions,
): EventDesc<A>;
export function event<const A extends Params>(
  args: A,
  description: string,
  options?: EventOptions,
): EventDesc<A> {
  return {
    kind: "event",
    args,
    description,
    subscribable: options?.subscribable ?? true,
    ...(options?.docs ? { docs: options.docs } : {}),
    ...(options?.coalesce ? { coalesce: options.coalesce } : {}),
    ...(options?.borrowed ? { borrowed: true } : {}),
    ...(options?.awaited ? { awaited: options.awaited } : {}),
    ...(options?.hold ? { hold: options.hold } : {}),
  };
}

export function constant(value: ConstDesc["value"], description: string): ConstDesc {
  return { kind: "const", value, description };
}

// ── Descriptors ──────────────────────────────────────────────────────────

type Members<D> = Readonly<Record<string, D>>;
/** Constructors by name; a list is one entry per arity. */
export type Ctors = Readonly<Record<string, CtorDesc | readonly CtorDesc[]>>;

export interface ServiceDesc<
  M extends Members<MethodDesc> = Members<MethodDesc>,
  P extends Members<PropDesc> = Members<PropDesc>,
> {
  readonly kind: "service";
  readonly name: string;
  /** The Wren module the class is imported from (`import "system/files" for Files`):
   *  a generated class's TypeScript module path (sdk/wren/gen/module-path.ts).
   *  "main" for a class compiled into the program's own module (the
   *  bootstrap: Wrench's object model). */
  readonly module: string;
  /** Markdown after the one-line description: the class's overview. */
  readonly docs: string;
  /** Host method namespace: `<wire>.<member>`. Defaults to the lowercased name. */
  readonly wire: string;
  readonly description: string;
  readonly methods: M;
  /** Static props (`Screen.width`). */
  readonly props: P;
  /** Static constants (`Color.red`), answered in the VM. */
  readonly constants: Members<ConstDesc>;
  /** Wren members emitted verbatim into the class (helpers VM members call). */
  readonly wren: string;
  /** `@wren-thread vm`: answered in the VM's own thread through
   *  `LocalHost_.local` (sdk/wren/bindings/local.ts), not by the page. */
  readonly thread?: "vm";
}

/** Who delivers a class's events. "host": `on<Event>(fn)` hands the block to
 *  the host, which calls it back (`fire.Click(...)`). "vm": the class keeps
 *  its blocks itself — its fragment declares `on_(event, fn)`, which
 *  `on<Event>(fn)` calls — and the embedder runs them (Wrench's routed
 *  events: the form's handler, then the block, with one Event). */
export type Listeners = "host" | "vm";

export interface ClassDesc<
  P extends Members<PropDesc> = Members<PropDesc>,
  M extends Members<MethodDesc> = Members<MethodDesc>,
  E extends Members<EventDesc> = Members<EventDesc>,
  L extends Listeners = Listeners,
> {
  readonly kind: "class";
  readonly name: string;
  /** The Wren module the class is imported from (`import "system/files" for Files`):
   *  a generated class's TypeScript module path (sdk/wren/gen/module-path.ts).
   *  "main" for a class compiled into the program's own module (the
   *  bootstrap: Wrench's object model). */
  readonly module: string;
  /** Markdown after the one-line description: the class's overview. */
  readonly docs: string;
  readonly wire: string;
  readonly description: string;
  readonly extends: ClassDesc | null;
  readonly props: P;
  readonly methods: M;
  readonly events: E;
  readonly listeners: L;
  readonly constructors: Ctors;
  /** Wren members emitted verbatim into the class. */
  readonly wren: string;
  /** `@wren-thread vm`: answered in the VM's own thread through
   *  `LocalHost_.local` (sdk/wren/bindings/local.ts), not by the page. */
  readonly thread?: "vm";
  /** false: the class declares no generated constructor and registers no
   *  proxy maker — its fragment constructs instances and interns them with
   *  `Refs_.add(id, this)` (a Wrench form: made by the user's subclass). */
  readonly construct: boolean;
  /** false (a root class): the fragment declares `id_`, the receiver every
   *  host member sends — a preamble may run first (a Wrench control loads
   *  its form). The generated `construct new_(id)` still stores `_id`. */
  readonly idGetter: boolean;
  /** A name-only reference (`classRef`), for a class that names itself. */
  readonly ref?: true;
  /** Wren library classes its VM members use, by module (`std/signal`'s
   *  Signal for a widget's bind and each): the module imports them. */
  readonly wrenImports?: Readonly<Record<string, readonly string[]>>;
}

/** One type parameter of a generated class: `T`, bounded by a class. */
export interface TypeParamDesc {
  readonly name: string;
  /** The class an argument must be (and an omitted one is). */
  readonly bound?: string;
}

/** A value class's record twin, as a run-time check reads it. */
export interface ValueRecordTwin {
  /** Every key the record has. */
  readonly keys: readonly string[];
  /** The keys a Map must have. */
  readonly required: readonly string[];
}

export interface ValueDesc<
  F extends Params = Params,
  A extends Params = Params,
  S extends Members<MethodDesc> = Members<MethodDesc>,
  C extends Ctors = Ctors,
  P extends Members<PropDesc> = Members<PropDesc>,
  M extends Members<MethodDesc> = Members<MethodDesc>,
  SP extends Members<PropDesc> = Members<PropDesc>,
> {
  readonly kind: "value";
  readonly name: string;
  /** The Wren module the class is imported from (`import "system/files" for Files`):
   *  a generated class's TypeScript module path (sdk/wren/gen/module-path.ts).
   *  "main" for a class compiled into the program's own module (the
   *  bootstrap: Wrench's object model). */
  readonly module: string;
  /** Markdown after the one-line description: the class's overview. */
  readonly docs: string;
  /** Host method namespace of its statics: `<wire>.<member>`. */
  readonly wire: string;
  readonly description: string;
  readonly extends: ValueDesc | null;
  /** Its type parameters (`PressSample(of T as Widget)`): types for the
   *  editor only; nothing at run time. */
  readonly typeParams: readonly TypeParamDesc[];
  /** Fields declared here. */
  readonly fields: F;
  /** Inherited fields first, then these. */
  readonly allFields: A;
  /** The keys of the record named like the class (its twin, T9b), and
   *  which of them are required: a Map with those keys stands for the value
   *  where one is declared, so a checked annotation admits it too. */
  readonly record?: ValueRecordTwin;
  /** Static methods on the value's class the host answers (`Date.now()`):
   *  how code gets a value it cannot build itself. Not inherited. */
  readonly statics: S;
  /** Read-only static properties the host answers (`Color.accent`): a
   *  well-known value read without parentheses. Not inherited. */
  readonly staticProps: SP;
  /** A field's one-line description, for the fields that have one. */
  readonly fieldDocs: Readonly<Record<string, string>>;
  /** Constructors (`Font.new(name, size)`): VM ones build the Map `_m`
   *  themselves, a host one asks the host for it. */
  readonly constructors: C;
  /** Instance props and methods: VM members (`PrintDocument.line`), or host
   *  members that receive the value's fields as `self` (`Font.withBold`). */
  readonly props: P;
  readonly methods: M;
  /** Wren members emitted verbatim into the class. */
  readonly wren: string;
  /** `@wren-thread vm`: answered in the VM's own thread through
   *  `LocalHost_.local` (sdk/wren/bindings/local.ts), not by the page. */
  readonly thread?: "vm";
}

export interface TopicDesc<P extends Params = Params> {
  readonly kind: "topic";
  readonly topic: string;
  readonly description: string;
  readonly payload: P;
}

export type AnyDesc = ServiceDesc | ClassDesc | ValueDesc | TopicDesc;

export function defineService<
  const M extends Members<MethodDesc> = NoMembers,
  const P extends Members<PropDesc> = NoMembers,
>(
  name: string,
  spec: {
    readonly description: string;
    readonly wire?: string;
    readonly methods?: M;
    readonly props?: P;
    readonly constants?: Members<ConstDesc>;
    readonly wren?: string;
    readonly module?: string;
    readonly docs?: string;
    readonly thread?: "vm";
  },
): ServiceDesc<M, P> {
  return {
    kind: "service",
    name,
    module: spec.module ?? "main",
    docs: spec.docs ?? "",
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    methods: (spec.methods ?? {}) as M,
    props: (spec.props ?? {}) as P,
    constants: spec.constants ?? {},
    wren: spec.wren ?? "",
    ...(spec.thread ? { thread: spec.thread } : {}),
  };
}

export function defineClass<
  const P extends Members<PropDesc> = NoMembers,
  const M extends Members<MethodDesc> = NoMembers,
  const E extends Members<EventDesc> = NoMembers,
  X extends ClassDesc | null = null,
  const L extends Listeners = "host",
  const K extends Ctors = NoMembers,
>(
  name: string,
  spec: {
    readonly description: string;
    readonly wire?: string;
    readonly extends?: X;
    readonly props?: P;
    readonly methods?: M;
    readonly events?: E;
    readonly listeners?: L;
    readonly constructors?: K;
    readonly wren?: string;
    readonly construct?: boolean;
    readonly idGetter?: boolean;
    readonly module?: string;
    readonly docs?: string;
    readonly wrenImports?: Readonly<Record<string, readonly string[]>>;
    readonly thread?: "vm";
  },
): Omit<ClassDesc<P, M, E, L>, "extends" | "constructors"> & {
  readonly extends: X;
  readonly constructors: K;
} {
  return {
    kind: "class",
    name,
    module: spec.module ?? "main",
    docs: spec.docs ?? "",
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    extends: (spec.extends ?? null) as X,
    props: (spec.props ?? {}) as P,
    methods: (spec.methods ?? {}) as M,
    events: (spec.events ?? {}) as E,
    listeners: (spec.listeners ?? spec.extends?.listeners ?? "host") as L,
    constructors: (spec.constructors ?? {}) as K,
    wren: spec.wren ?? "",
    construct: spec.construct ?? spec.extends?.construct ?? true,
    idGetter: spec.idGetter ?? true,
    ...(spec.wrenImports ? { wrenImports: spec.wrenImports } : {}),
    ...(spec.thread ? { thread: spec.thread } : {}),
  };
}

/** Makes a stand-in value shape answer with `real`'s fields: a value that
 *  names itself, or two values that name each other, are generated with a
 *  fields-less stand-in (a descriptor cannot name itself while it is being
 *  defined), bound here once the real one exists. */
export function bindShape(shape: ValueDesc, real: ValueDesc): void {
  Object.defineProperty(shape, "allFields", { get: () => real.allFields, configurable: true });
  Object.defineProperty(shape, "fields", { get: () => real.fields, configurable: true });
}

/** A class by name only, for a member of a class that takes or returns
 *  the class itself (`Menu.add(item)`): the wire needs only the name. Its
 *  host type is an instance with no members the compiler knows. */
export function classRef(name: string): ClassDesc {
  return {
    kind: "class",
    name,
    module: "main",
    docs: "",
    wire: name.toLowerCase(),
    description: "",
    extends: null,
    props: {},
    methods: {},
    events: {},
    listeners: "host",
    constructors: {},
    wren: "",
    construct: true,
    idGetter: true,
    ref: true,
  };
}

type Merge<A, B> = {
  [K in keyof A | keyof B]: K extends keyof B ? B[K] : K extends keyof A ? A[K] : never;
};

export function defineValue<
  const F extends Params,
  X extends ValueDesc | null = null,
  const S extends Members<MethodDesc> = NoMembers,
  const C extends Ctors = NoMembers,
  const P extends Members<PropDesc> = NoMembers,
  const M extends Members<MethodDesc> = NoMembers,
  const SP extends Members<PropDesc> = NoMembers,
>(
  name: string,
  spec: {
    readonly description: string;
    readonly extends?: X;
    readonly typeParams?: readonly TypeParamDesc[];
    readonly fields: F;
    readonly fieldDocs?: { readonly [K in keyof F]?: string };
    readonly statics?: S;
    readonly staticProps?: SP;
    readonly wire?: string;
    readonly constructors?: C;
    readonly props?: P;
    readonly methods?: M;
    readonly wren?: string;
    readonly module?: string;
    readonly docs?: string;
    readonly thread?: "vm";
    readonly record?: ValueRecordTwin;
  },
): ValueDesc<F, X extends ValueDesc ? Merge<X["allFields"], F> : F, S, C, P, M, SP> & {
  readonly extends: X;
} {
  const parent = spec.extends ?? null;
  return {
    kind: "value",
    name,
    module: spec.module ?? "main",
    docs: spec.docs ?? "",
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    extends: parent as X,
    typeParams: spec.typeParams ?? [],
    fields: spec.fields,
    allFields: { ...parent?.allFields, ...spec.fields } as never,
    statics: (spec.statics ?? {}) as S,
    staticProps: (spec.staticProps ?? {}) as SP,
    fieldDocs: (spec.fieldDocs ?? {}) as Readonly<Record<string, string>>,
    constructors: (spec.constructors ?? {}) as C,
    props: (spec.props ?? {}) as P,
    methods: (spec.methods ?? {}) as M,
    wren: spec.wren ?? "",
    ...(spec.thread ? { thread: spec.thread } : {}),
    ...(spec.record ? { record: spec.record } : {}),
  };
}

export function defineEvent<const P extends Params>(
  topic: string,
  spec: { readonly description: string; readonly payload: P },
): TopicDesc<P> {
  return { kind: "topic", topic, description: spec.description, payload: spec.payload };
}

/** A class and its ancestors, root first. */
export function lineage(cls: ClassDesc): ClassDesc[] {
  const chain: ClassDesc[] = [];
  for (let c: ClassDesc | null = cls; c; c = c.extends) chain.unshift(c);
  return chain;
}

/** The event `name` of a class or one of its ancestors. */
export function eventOf(cls: ClassDesc, name: string): EventDesc | undefined {
  for (let c: ClassDesc | null = cls; c; c = c.extends) {
    const e = propertyAt(c.events, name);
    if (e) return e;
  }
  return undefined;
}

/** A constructor entry's arities, as a list. */
export function ctorList(entry: CtorDesc | readonly CtorDesc[]): readonly CtorDesc[] {
  const isList = (value: CtorDesc | readonly CtorDesc[]): value is readonly CtorDesc[] =>
    Array.isArray(value);
  return isList(entry) ? entry : [entry];
}

// ── The inferred implementation contract ─────────────────────────────────

/** What the host returns for a declared return type. */
/** What an implementation may hand back: the host value, with its lists
 *  (and records' lists) readonly — a TypeScript API may return a readonly
 *  array, and the binding only reads what it is given. */
type Outgoing<T> = T extends readonly (infer U)[]
  ? readonly Outgoing<U>[]
  : T extends { readonly [INSTANCE]: infer C extends ClassDesc }
    ? string extends keyof C["props"]
      ? object // a handle named by name (a value's Run): its class is not known here
      : T
    : T extends (...args: never[]) => unknown
      ? T
      : T extends object
        ? { readonly [K in keyof T]: Outgoing<T[K]> }
        : T;

type ReturnOf<R> = ReturnType<
  R extends { readonly type: "void" } ? () => void : () => Outgoing<HostOf<R>>
>;

type MethodImpl<D> =
  D extends MethodDesc<infer P, infer R>
    ? (args: ArgsOf<P>, caller: Caller) => Awaitable<ReturnOf<R>>
    : never;

type PropImpl<D> =
  D extends PropDesc<infer T, infer RO>
    ? RO extends true
      ? { readonly get: () => Awaitable<HostOf<T>>; readonly set?: never }
      : {
          readonly get: () => Awaitable<HostOf<T>>;
          readonly set: (value: HostOf<T>) => Awaitable<void>;
        }
    : never;

/** The members of a record the host answers. */
export type HostKeys<M> = {
  [K in keyof M]: M[K] extends { readonly where: "host" } ? K : never;
}[keyof M];

/** Members declared on a class and every ancestor. `D` bounds the walk: the
 *  constraint `ClassDesc` itself has an unbounded `extends` chain. */
type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7];
type Parent<C> = C extends { readonly extends: infer X } ? X : null;
// Inferred from the member records themselves: inferring a type argument
// of ClassDesc from an EMPTY record (`{}`) yields its constraint, a string
// index that turns every key lookup below into `never`.
type AllProps<C, D extends number = 8> = [D] extends [never]
  ? NoMembers
  : C extends ClassDesc & { readonly props: infer P }
    ? (Parent<C> extends ClassDesc ? AllProps<Parent<C>, Depth[D]> : NoMembers) & P
    : NoMembers;
// A class's own member of an inherited member's name decides that name's
// kind (a VM `items(source, render)` over a widget's host `items(value)`):
// the inherited host member's implementation still serves its own wire,
// through the superclass's members a subclass's spread.
type AllMethods<C, D extends number = 8> = [D] extends [never]
  ? NoMembers
  : C extends ClassDesc & { readonly methods: infer M }
    ? (Parent<C> extends ClassDesc ? Omit<AllMethods<Parent<C>, Depth[D]>, keyof M> : NoMembers) & M
    : NoMembers;
type AllEvents<C, D extends number = 8> = [D] extends [never]
  ? NoMembers
  : C extends ClassDesc & { readonly events: infer E }
    ? (Parent<C> extends ClassDesc ? AllEvents<Parent<C>, Depth[D]> : NoMembers) & E
    : NoMembers;

/** `fire.Click({})`, `fire.MouseDown({ button, x, y })`. */
export type Fire<E> = {
  // Readonly like a return (`Outgoing`): the binding only reads a sample.
  readonly [K in keyof E]: E[K] extends EventDesc<infer A, infer Awaited>
    ? Awaited extends true
      ? (args: Outgoing<ArgsOf<A>>) => Promise<void>
      : (args: Outgoing<ArgsOf<A>>) => void
    : never;
};

/** The host members of one record of props. */
export type PropsImpl<P> = { readonly [K in HostKeys<P>]: PropImpl<P[K]> };
/** The host members of one record of methods. */
export type MethodsImpl<M> = { readonly [K in HostKeys<M>]: MethodImpl<M[K]> };

/** A service's static prop: like a class's, and told who reads it (an
 *  app's service asks the reader's permission). */
type ServicePropImpl<D> =
  D extends PropDesc<infer T, infer RO>
    ? RO extends true
      ? { readonly get: (caller: Caller) => Awaitable<HostOf<T>>; readonly set?: never }
      : {
          readonly get: (caller: Caller) => Awaitable<HostOf<T>>;
          readonly set: (value: HostOf<T>, caller: Caller) => Awaitable<void>;
        }
    : never;

/** A service's host implementation: one function per host method, and a
 *  getter (and setter) per host static prop. */
export type ServiceImpl<S extends ServiceDesc> = MethodsImpl<S["methods"]> &
  ([HostKeys<S["props"]>] extends [never]
    ? NoMembers
    : { readonly props: { readonly [K in HostKeys<S["props"]>]: ServicePropImpl<S["props"][K]> } });

/** What an app's service member returns, as its generated adapter reads it
 *  from the app's `wrenService` (the generator checked the app's type). */
export type AppServiceReturn<M> =
  M extends MethodDesc<infer _P, infer R> ? Awaitable<ReturnOf<R>> : never;

/** An app's service bus property's value, as its adapter reads the
 *  topic's cell (sdk/system/bus.ts) without loading the app. */
export type AppServicePropertyValue<P> = P extends PropDesc<infer T, infer _RO> ? HostOf<T> : never;

/** A value's fields as the host sees them. */
export type FieldsOf<V extends ValueDesc> = ArgsOf<V["allFields"]>;

type SelfMethodImpl<V extends ValueDesc, D> =
  D extends MethodDesc<infer P, infer R>
    ? (args: ArgsOf<P> & { readonly self: FieldsOf<V> }, caller: Caller) => Awaitable<ReturnOf<R>>
    : never;

type CtorImpl<V extends ValueDesc, D> =
  D extends CtorDesc<infer P> ? (args: ArgsOf<P>, caller: Caller) => Awaitable<FieldsOf<V>> : never;

type HostCtorKeys<C> = {
  [K in keyof C]: C[K] extends { readonly where: "host" } ? K : never;
}[keyof C];

/** A value's host implementation: its statics, its host constructors (the
 *  new value's fields), and its host instance members, which receive the
 *  value's fields as `self`. */
export type StaticsImpl<V extends ValueDesc> = {
  readonly statics: { readonly [K in keyof V["statics"]]: MethodImpl<V["statics"][K]> };
} & ([HostKeys<V["staticProps"]>] extends [never]
  ? NoMembers
  : {
      readonly staticProps: {
        readonly [K in HostKeys<V["staticProps"]>]: () => Awaitable<
          V["staticProps"][K] extends PropDesc<infer T> ? HostOf<T> : never
        >;
      };
    }) &
  ([HostCtorKeys<V["constructors"]>] extends [never]
    ? NoMembers
    : {
        readonly constructors: {
          readonly [K in HostCtorKeys<V["constructors"]>]: CtorImpl<V, V["constructors"][K]>;
        };
      }) &
  ([HostKeys<V["methods"]>] extends [never]
    ? NoMembers
    : {
        readonly methods: {
          readonly [K in HostKeys<V["methods"]>]: SelfMethodImpl<V, V["methods"][K]>;
        };
      }) &
  ([HostKeys<V["props"]>] extends [never]
    ? NoMembers
    : {
        readonly props: {
          readonly [K in HostKeys<V["props"]>]: (
            self: FieldsOf<V>,
          ) => Awaitable<V["props"][K] extends PropDesc<infer T> ? HostOf<T> : never>;
        };
      });

/** An instance's host implementation. `wire` runs once, when the instance
 *  first crosses into a VM, and may return an unwire for that VM's dispose;
 *  a class whose events the VM delivers has none. */
export type ClassImpl<C extends ClassDesc> = {
  readonly props: PropsImpl<AllProps<C>>;
  readonly methods: MethodsImpl<AllMethods<C>>;
  /** Events wired LAZILY: `Click` runs once, when a script first gives the
   *  instance a block for Click (subscribing some hooks changes what a
   *  widget does: a press handler makes it the press target). */
  readonly events?: {
    readonly [K in keyof AllEvents<C>]?: (fire: Fire<AllEvents<C>>[K], caller: Caller) => void;
  };
} & ([keyof AllEvents<C>] extends [never]
  ? { readonly wire?: never }
  : // Only a class whose events the host delivers must be wired; an erased
    // ClassDesc (either kind) may be.
    [C["listeners"]] extends ["host"]
    ? // Wired at once (`wire`), or lazily per event (`events`).
        | { readonly wire: (fire: Fire<AllEvents<C>>) => undefined | (() => void) }
        | {
            readonly wire?: never;
            readonly events: {
              readonly [K in keyof AllEvents<C>]?: (
                fire: Fire<AllEvents<C>>[K],
                caller: Caller,
              ) => void;
            };
          }
    : [C["listeners"]] extends ["vm"]
      ? { readonly wire?: never }
      : // Method syntax, so a concrete class's wire (its own events) fits the
        // erased one: a class naming itself (`classRef`, `Menu.items`) has
        // an erased ClassDesc as its return type.
        { wire?(fire: Fire<AllEvents<C>>): undefined | (() => void) });

const INSTANCE: unique symbol = Symbol("wren-binding-instance");

/** A host object a `t.handle(C)` value carries. */
export type Instance<C extends ClassDesc> = ClassImpl<C> & { readonly [INSTANCE]: C };

/** A service descriptor bound to its host implementation — or a value
 *  descriptor bound to its statics' (they dispatch the same way). */
export interface ServiceBinding<
  S extends ServiceDesc | ValueDesc | ClassDesc = ServiceDesc | ValueDesc | ClassDesc,
> {
  readonly desc: S;
  readonly impl: S extends ServiceDesc
    ? Partial<ServiceImpl<S>>
    : S extends ValueDesc
      ? Partial<StaticsImpl<S>>
      : S extends ClassDesc
        ? ClassConstructorsImpl
        : never;
}

/** What `implement` takes for a descriptor. */
export type ImplOf<D> = D extends ServiceDesc
  ? ServiceImpl<D>
  : D extends ClassDesc
    ? ClassImpl<D>
    : D extends ValueDesc
      ? StaticsImpl<D>
      : never;

/** Bind a service (or a value's statics) to its full implementation, or
 *  make one class instance. One conditional signature (not overloads), so a
 *  mistake is reported at the member that is wrong. */
export function implement<D extends ServiceDesc | ClassDesc | ValueDesc>(
  desc: D,
  impl: ImplOf<D>,
): D extends ServiceDesc | ValueDesc
  ? ServiceBinding<D>
  : D extends ClassDesc
    ? Instance<D>
    : never {
  if (desc.kind === "service" || desc.kind === "value") return { desc, impl } as never;
  return instanceOf(desc, impl) as never;
}

/** A class's host constructors (`Button.new("OK")`): each returns the new
 *  host instance, which becomes the script's handle. */
export interface ClassConstructorsImpl {
  readonly constructors: Readonly<
    Record<string, (args: Record<string, unknown>, caller: Caller) => object>
  >;
}

type CtorParams<E> =
  E extends CtorDesc<infer P> ? P : E extends readonly CtorDesc<infer P>[] ? P : never;

/** Bind a class's host constructors, each typed by its descriptor. */
export function constructorsOf<C extends ClassDesc>(
  desc: C,
  constructors: {
    readonly [K in keyof C["constructors"]]: (
      args: ArgsOf<CtorParams<C["constructors"][K]>>,
      caller: Caller,
    ) => object;
  },
): ServiceBinding<C> {
  return { desc, impl: { constructors } } as unknown as ServiceBinding<C>;
}

/** Mark a host object as an instance of `desc` without checking it against
 *  the descriptor — for an embedder that assembles a class's
 *  implementation generically from the descriptor itself (Wrench's controls:
 *  one prop implementation per stored key), where the compiler cannot see
 *  the members line up. Prefer `implement` everywhere else. */
export function instanceOf<C extends ClassDesc>(desc: C, impl: object): Instance<C> {
  return Object.assign(Object.create(null), impl, { [INSTANCE]: desc }) as never;
}

/** A test double: a service with only the members a test exercises. The
 *  rest keep whatever implementation the VM already has. */
export function stub<S extends ServiceDesc | ValueDesc>(
  desc: S,
  impl: ServiceBinding<S>["impl"],
): ServiceBinding<S> {
  return { desc, impl } as ServiceBinding<S>;
}

/** The class an instance was implemented for, or null for any other value. */
export function instanceClass(value: unknown): ClassDesc | null {
  if (typeof value !== "object" || value === null) return null;
  return (value as { [INSTANCE]?: ClassDesc })[INSTANCE] ?? null;
}

/** `desc` or one of its subclasses. */
export function isA(desc: ClassDesc | null, ancestor: { readonly name: string }): boolean {
  for (let d = desc; d; d = d.extends) if (d === ancestor || d.name === ancestor.name) return true;
  return false;
}
