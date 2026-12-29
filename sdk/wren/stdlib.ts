// The Wren desktop library a VM gets with `createVM({ stdlib: true })`.
//
// Two parts:
//   - the BOOTSTRAP, compiled into every such VM's "main" module before the
//     caller's source: the host plumbing (Host, Refs_, Callbacks_) and the
//     pure-Wren helpers (JSON, Ensure, Error, ArgumentError, Runtime);
//   - the MODULES a program imports by name. Every class generated from the
//     TypeScript source (sdk/wren/generated/, scripts/build-wren-bindings.mjs)
//     lives in the Wren module that mirrors its TypeScript module's path —
//     `import "system/files" for Files`, `import "system/dialog" for Dialog` — and compiles the
//     first time a program imports it. Nothing generated is in scope without
//     an import. Two modules have no TypeScript module to mirror:
//     "wren/stdlib/folder-action" (hand Wren over the script bus, named by
//     its file's path) and "apps" (one class per app that declares verbs,
//     synthesized from the registry at boot).
//
// Each realm supplies the generated adapters it offers; descriptors and
// module sources remain available when an adapter is unavailable. Each VM
// owns its bound methods; an embedder passes `hosts` to add its own classes
// or answer a descriptor itself (stdlibBindings).

import { hostSource } from "./host-source.ts";
import {
  generatedBindingsSource,
  type GeneratedBindingsSource,
  type GeneratedModule,
} from "./generated-bindings-source.ts";
import * as registry from "../system/apps.ts";
import { synthesizeAppClasses } from "../system/scripting/dictionary.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "./stdlib-files.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { bindHost, type HostBindings } from "./bindings/dispatch.ts";
import { makeProgram } from "../system/program/internal/program.ts";
import type { AnyDesc, ServiceBinding } from "./bindings/define.ts";
import type { RefuseUnfaked, VMHosts, VMProgram } from "./types.ts";
import type { DrawingThread } from "../platform/drawing/thread.ts";
import {
  bindingRuntimeSource,
  debugDump,
  emitWrenModule,
  reachable,
} from "./bindings/emit-wren.ts";
import { DESIGNER_CONTROLS } from "./generated/designer/index.ts";

/** `localStorage["yore.wren.bindingsDebug"]="1"` dumps the bootstrap and
 *  every module's source, numbered, when the stdlib is first assembled. */
const bindingsDebug = () => readLocalStorage("yore.wren.bindingsDebug") === "1";

/** The module of the per-app verb classes (`import "apps" for Calc`). */
export const APPS_MODULE = "apps";
/** JSON's module (sdk/std/json.wren). */
export const JSON_MODULE = "std/json";
/** Signal's module (sdk/std/signal.wren): the reactive values widgets bind to. */
export const SIGNAL_MODULE = "std/signal";

/** The site root: stdlib-files.ts names repo-relative paths. */
const SITE = new URL("../../", import.meta.url);
async function fetchText(path: string): Promise<string> {
  const url = new URL(path, SITE);
  if (url.protocol === "file:") {
    try {
      const { desktopEnvironment } =
        await import("../system/environment/internal/ui-environment.ts");
      const bytes = await desktopEnvironment().services.assets.read(path);
      return new TextDecoder().decode(bytes);
    } catch {
      /* Fall through to fetch when assets are not bound (e.g. headless Bun tests). */
    }
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`wren stdlib: ${path} ${String(r.status)}`);
  return r.text();
}

/** Each bootstrap and module table made so far, by carried set (`cacheKey`):
 *  a realm makes VMs from one source, but a test realm may make both kinds. */
const cachedSources = new Map<string, string>();
const cachedModules = new Map<string, Record<string, string>>();

/** What a standalone app's program is told when it imports a module the
 *  package does not carry. */
const notCarried = (name: string) => `${name} is not available in a standalone app`;

/** The generated modules a carried set names (GeneratedBindingsSource
 *  .modules), out of those `source` serves: every one when it is absent. A
 *  hand-written module in the set is fine (they always come along); any
 *  other name is a mistake. */
function carriedGenerated(
  modules: readonly string[] | undefined,
  source: GeneratedBindingsSource,
): readonly GeneratedModule[] {
  if (!modules) return source.generated;
  const wanted = new Set(modules);
  const generated = new Set<string>(source.libraryModules);
  for (const name of wanted)
    if (!generated.has(name) && !Object.hasOwn(STDLIB_MODULE_FILES, name))
      throw new Error(`No Wren module "${name}" is generated or written`);
  const served = source.generated.filter((m) => wanted.has(m.path));
  // A carried module this source has no descriptors for would compile as
  // nothing: say so rather than serve an empty module.
  const missing = [...wanted].filter(
    (name) => generated.has(name) && !served.some((m) => m.path === name),
  );
  if (missing.length)
    throw new Error(`${source.name} serves no descriptors for ${missing.join(", ")}`);
  return served;
}

/** "*" for every module; else the carried generated modules, one per line
 *  (a set of hand-written modules only is the empty line, not "*"). */
const cacheKey = (generated: readonly { readonly path: string }[], modules?: readonly string[]) =>
  modules ? `\n${generated.map((m) => m.path).join("\n")}` : "*";

/** Every importable module a stdlib program may name (Runtime.modules):
 *  with `modules`, only those generated modules, the hand-written ones, and
 *  not "apps", whose verbs reach other apps. */
export function stdlibModuleNames(
  modules?: readonly string[],
  source: GeneratedBindingsSource = generatedBindingsSource(),
): string[] {
  return [
    ...carriedGenerated(modules, source).map((m) => m.path),
    ...Object.keys(STDLIB_MODULE_FILES),
    ...(modules ? [] : [APPS_MODULE]),
  ].sort();
}

/** The bootstrap compiled into every stdlib VM's "main" module. With
 *  `modules`, a class arrives only as one of the carried modules' classes
 *  (ClassModules_ loads no other module). */
export async function loadStdlibSource(
  modules?: readonly string[],
  bindings: GeneratedBindingsSource = generatedBindingsSource(),
): Promise<string> {
  const generated = carriedGenerated(modules, bindings);
  const key = cacheKey(generated, modules);
  const cached = cachedSources.get(key);
  if (cached) return cached;
  const parts = await Promise.all(STDLIB_FILES.map(fetchText));
  const runtimeModules = `class RuntimeModules_ {\n  static list { ${JSON.stringify(stdlibModuleNames(modules, bindings))} }\n}\n`;
  const classModules: Record<string, string> = {};
  for (const m of generated)
    for (const d of m.descriptors) if (d.kind !== "topic") classModules[d.name] = m.path;
  const source = [
    hostSource(true),
    ...parts,
    bindingRuntimeSource(classModules),
    runtimeModules,
  ].join("\n");
  if (bindingsDebug()) console.debug(`[wren-bindings] bootstrap\n${debugDump(source)}`);
  cachedSources.set(key, source);
  return source;
}

/** The modules a stdlib VM may import, by name. With `modules`, only the
 *  carried generated modules and the hand-written ones: an import of any
 *  other finds no module, and `standaloneErrors` says why. */
export async function loadStdlibModules(
  modules?: readonly string[],
  source: GeneratedBindingsSource = generatedBindingsSource(),
): Promise<Record<string, string>> {
  const generated = carriedGenerated(modules, source);
  const key = cacheKey(generated, modules);
  const cached = cachedModules.get(key);
  if (cached) return modules ? cached : withAppsModule(cached);
  const out: Record<string, string> = {};
  for (const m of generated) out[m.path] = emitWrenModule(m.descriptors, m.path);
  for (const [name, file] of Object.entries(STDLIB_MODULE_FILES)) out[name] = await fetchText(file);
  if (bindingsDebug())
    for (const [name, source] of Object.entries(out))
      console.debug(`[wren-bindings] module "${name}"\n${debugDump(source)}`);
  cachedModules.set(key, out);
  return modules ? out : withAppsModule(out);
}

/** A carried set's runtime error messages, as its program should read them:
 *  Wren's "Could not load module" for a module the desktop library has (a
 *  generated one, or "apps") but the set does not carry says it is not
 *  available in a standalone app. Wren keeps no module that failed to load,
 *  so every later import of it, bare or not, says so again. `embedded`
 *  names the embedder's own modules (`VMOptions.modules`), which are never
 *  the library's. */
export function standaloneErrors(
  modules: readonly string[],
  embedded: readonly string[] = [],
  source: GeneratedBindingsSource = generatedBindingsSource(),
): (message: string) => string {
  const carried = new Set<string>(carriedGenerated(modules, source).map((m) => m.path));
  const own = new Set(embedded);
  const refused = new Set(
    [...source.libraryModules, APPS_MODULE].filter((name) => !carried.has(name) && !own.has(name)),
  );
  return (message) => {
    const module = /^Could not load module '([^']*)'\.$/.exec(message)?.[1];
    return module !== undefined && refused.has(module) ? notCarried(module) : message;
  };
}

/** The "apps" module is made for each VM: apps come and go (a made app is
 *  registered, re-made with new verbs, uninstalled) while the rest of the
 *  library stays as it was. */
function withAppsModule(modules: Record<string, string>): Record<string, string> {
  return {
    ...modules,
    [APPS_MODULE]:
      `import "system/scripting/apps" for Apps\n\n` + synthesizeAppClasses(registry.APPS),
  };
}

// The per-VM handle createVM threads through (vm is filled in after the
// VM's closures exist — see sdk/wren/index.ts).
type VmRefLike = {
  /** Interpret stdlib glue as library code (no user-line offset). */
  interpretLibrary: ((src: string) => Promise<number>) | null;
  disposers: Array<() => void>;
  /** Disposes the VM (set once it is made): Program.end(). */
  end?: (() => void) | null;
  /** Where the VM's program draws (a worker VM's thread; set once made). */
  drawing?: DrawingThread | null;
  /** Called at the start of each interpret (the bindings' block stack). */
  interpretStarted?: (() => void) | null;
  interpretEnded?: (() => void) | null;
  debugPaused?: ((paused: boolean) => void) | null;
};

/** `VMHosts.refuseUnfaked`'s rule, by tier and desktop-owned factory. A
 *  generated binding that no `hosts.bindings` entry replaces is refused
 *  unless it is exempt:
 *
 *  - `"all"` (the design-time preview): deny by default. Exempt are the
 *    Wren modules under `std/` (pure: time, timers, number formats; no
 *    effect outside the calling program) and `ALLOWED_UNFAKED`. Everything
 *    else acts on the desktop or the network (`system/`, `net/`) or opens
 *    things on it: windows, popovers, printing, shares (`gui/`), and
 *    markdown/archive (`lib/`) are refused too, harmless as the last two
 *    are. A new module is refused with no list to update.
 *  - `"desktop"` (a test run): only the services that reach the desktop or
 *    the network are refused: `system/`, `net/`, and the `lib/documents`
 *    factory (its dependencies are the desktop's). Its generated handles
 *    remain usable when a replacing factory supplies isolated dependencies.
 *    `std/`, `gui/` and the rest of `lib/` stay, because a program builds UI and
 *    drawing in code, and those reach the desktop only through the UI
 *    environment they act in: a run has its own (testing/sandbox.ts), which
 *    shows its windows on recording renderers and has no float host and no
 *    sessions. `Program` and `Terminal` (`DESKTOP_OWN`) act on the caller's
 *    own handle, bar
 *    the members refused by name (`DESKTOP_OWN_REFUSED`).
 *
 *  A module answered in the VM's own thread (`@wren-thread vm`: gui/drawing,
 *  std/color, std/font) has no host binding and so is not affected.
 *
 *  Handle classes need no rule of their own: an instance of a refused
 *  module's class can only come from one of its (refused) constructors or
 *  service functions, or be the embedder's own object (a form's controls,
 *  unmounted in a preview), so their members run only on those. */
function refusedUnfaked(
  desc: { readonly module: string; readonly name: string },
  mode: RefuseUnfaked,
): boolean {
  if (desc.module.startsWith("std/")) return false;
  if (mode === "desktop") {
    if (DESKTOP_OWN.has(`${desc.module}:${desc.name}`)) return false;
    return (
      desc.module.startsWith("system/") ||
      desc.module.startsWith("net/") ||
      (desc.module === "lib/documents" && desc.name === "Documents")
    );
  }
  return !ALLOWED_UNFAKED.has(`${desc.module}:${desc.name}`);
}

/** `"desktop"`'s exemptions from the `system/` and `net/` refusal, each
 *  `<module>:<Class>`: bindings whose members act on the calling program's
 *  OWN handle (the `Program` the embedder supplied), not on the desktop.
 *  `Program.title`/`path`/`app`/`end`/`openFile`/`resource` and its
 *  `onOpen`/`onUrl`/`onLaunch` listeners go through that handle; the one
 *  member that installs a disc package is refused by name below.
 *  `Terminal.args`/`readLine`/`write` reach the terminal the embedder
 *  attached to that handle (`ProgramSpec.terminal`): the test runner's fake
 *  terminal. */
const DESKTOP_OWN: ReadonlySet<string> = new Set([
  "system/program:Program",
  "system/terminal:Terminal",
]);

/** `"desktop"`'s members of a `DESKTOP_OWN` class refused one by one
 *  (`<module>.<Class>.<member>`, the host wire): the ones that act on the
 *  desktop after all. `Program.disc` installs a disc package (downloads it,
 *  mounts it).
 *
 *  No `gui/` member is here: a run's widgets reach windows, floating
 *  surfaces, files and widget state through the UI environment they are
 *  shown in, which is the run's own (sdk/wren/runtime/testing/sandbox.ts) —
 *  `Caller.environment` included, so `Surface.open`, the popovers, quick
 *  open, `FileList`, `Image.file` and the colour recents all act on it. */
export const DESKTOP_OWN_REFUSED: ReadonlySet<string> = new Set(["system/program.Program.disc"]);

/** The refuse rule's exceptions: `<module>:<Class>` of generated bindings the
 *  form boot provably needs, each justified.
 *
 *  - Every Toolbox widget class, and Box: a Wrench form's Wren builds its
 *    own controls (sdk/wren/runtime/control-source.ts), so the boot makes
 *    them with their constructors and sets their stored rows. A widget made
 *    and set up reaches nothing until a window shows it, and a preview
 *    shows none: Window and Surface, and the toolkit's floating
 *    layer (`Toolkit.openPopover` and the rest), stay refused. */
const ALLOWED_UNFAKED: ReadonlySet<string> = new Set<string>([
  ...DESIGNER_CONTROLS.filter((d) => !d.tray).map((d) => `${d.module}:${d.widget}`),
  "gui/toolkit:Box",
  // A control's state looks (control-source.ts): a Style is a value the
  // widget keeps, and draws nothing of its own.
  "gui/toolkit:Style",
]);

/** Pure helpers a partial fake may keep from the real implementation under
 *  `refuseUnfaked` (`<Class>.<member>`): string/number computation only, no
 *  I/O, no storage, no prompts, no network. Vetted one by one against their
 *  TypeScript; a member of a replacing binding that is the real function and
 *  is not listed here is refused. */
const PURE_HELPERS: ReadonlySet<string> = new Set([
  // system/mail: text and id helpers (newMsgId only draws a random id)
  "Mail.newMsgId",
  "Mail.forwardBody",
  "Mail.forwardSubject",
  "Mail.fromText",
  "Mail.isMailPubkey",
  "Mail.relTime",
  "Mail.replyBody",
  "Mail.replySubject",
  "Mail.shortPub",
  // system/nostr: encoders, parsers and the built-in default lists (constants)
  "Nostr.defaultRelays",
  "Nostr.defaultBlossomServers",
  "Nostr.encodeNpub",
  "Nostr.decodeNpubOrHex",
  "Nostr.parseNostrUri",
  "Nostr.normalizeRelayUrl",
  "Nostr.parseNip05",
  "Nostr.mediaProxyUrl",
  // lib/calendar: date arithmetic and labels over numbers (no calendar data)
  "Calendar.categories",
  "Calendar.periodTitle",
  "Calendar.step",
  "Calendar.dayOf",
  "Calendar.monthOf",
  "Calendar.stepMonth",
  "Calendar.monthTitle",
  "Calendar.weekdayInitials",
  "Calendar.weekdayNames",
  "Calendar.hourAt",
  // net/chat: a pure string predicate. (Sharing.isReserved asks the
  // filesystem where its folders are, so a fake answers it.)
  "Chat.slugifyRoomName",
]);

/** What a refusal says, per sandbox: the design preview or a test run. */
const CONTEXT: Record<RefuseUnfaked, string> = {
  all: "a design preview",
  desktop: "a test run",
};
const IMPL_GROUPS = new Set(["props", "statics", "methods", "staticProps", "constructors"]);

/** `refuseUnfaked` for a binding that replaces a generated one. A fake that
 *  starts from the real implementation (`stub(X, { ...real, … })`) leaves
 *  every member it did not write answering with the REAL function: a
 *  settings write, a fetch, a store seed. Each member that is still the very
 *  function the generated binding has (and is no vetted pure helper) is
 *  swapped for a refusal; the members the fake wrote itself are the fake. */
function refuseSharedMembers(
  own: ServiceBinding,
  generated: readonly ServiceBinding[],
  mode: RefuseUnfaked,
): ServiceBinding {
  const desc = own.desc;
  if (desc.module.startsWith("std/")) return own;
  const real = generated.find((b) => b.desc === desc)?.impl as object | undefined;
  // A binding whose impl IS the generated one shares every member with it:
  // all of them are refused (bar the pure helpers), not none.
  if (!real) return own;
  const walk = (impl: object, twin: object | undefined, path: string): object => {
    const out: Record<string, unknown> = {};
    const entries: readonly (readonly [string, unknown])[] = Object.entries(impl);
    for (const [key, value] of entries) {
      const at = path ? `${path}.${key}` : key;
      const other = (twin as Record<string, unknown> | undefined)?.[key];
      if (typeof value === "function") {
        const member = at
          .split(".")
          .filter((part) => !IMPL_GROUPS.has(part))
          .join(".");
        out[key] =
          value === other && !PURE_HELPERS.has(`${desc.name}.${member}`)
            ? () => {
                throw new Error(`${desc.name}.${member} is not available in ${CONTEXT[mode]}`);
              }
            : value;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        out[key] = walk(value, typeof other === "object" && other !== null ? other : undefined, at);
      } else out[key] = value;
    }
    return out;
  };
  return { desc, impl: walk(own.impl as object, real, "") } as ServiceBinding;
}

/** The generated classes' host methods for one VM (JSON and binary): every
 *  generated module's adapter, plus the embedder's `hosts`. A host binding
 *  for the same descriptor as a generated one replaces it (a test's stub).
 *  Disposed with the VM, which ends everything its calls started (timers,
 *  subscriptions: the caller's signal aborts). */
export async function stdlibBindings(
  opts: {
    vmRef?: VmRefLike;
    hosts?: VMHosts;
    program?: VMProgram;
    /** The source the VM captured (default: the realm's). */
    source?: GeneratedBindingsSource;
  } = {},
): Promise<HostBindings> {
  const vmRef = opts.vmRef;
  const source = opts.source ?? generatedBindingsSource();
  const GENERATED_BINDINGS = await source.load();
  const given = opts.hosts?.bindings ?? [];
  const mode = opts.hosts?.refuseUnfaked ?? null;
  const unavailable: Array<{ desc: ServiceBinding["desc"]; reason: string }> = [];
  if (!source.complete) {
    const descriptors: AnyDesc[] = [];
    for (const module of source.generated) descriptors.push(...module.descriptors);
    if (mode) {
      for (const binding of given) {
        if (
          descriptors.includes(binding.desc) &&
          !GENERATED_BINDINGS.some((real) => real.desc === binding.desc)
        )
          throw new Error(
            `${binding.desc.name}: missing real implementation baseline for sandbox verification in ${source.name}`,
          );
      }
    }
    const available = new Set(
      reachable([
        ...GENERATED_BINDINGS.map((binding) => binding.desc),
        ...given.map((binding) => binding.desc),
        ...(opts.hosts?.classes ?? []),
      ]),
    );
    for (const desc of descriptors)
      if (desc.kind !== "topic" && !available.has(desc))
        unavailable.push({ desc, reason: `is unavailable in ${source.name}` });
  }
  const own = mode ? given.map((b) => refuseSharedMembers(b, GENERATED_BINDINGS, mode)) : given;
  const replaced = new Set(own.map((b) => b.desc));
  const defaults: readonly ServiceBinding[] = GENERATED_BINDINGS.filter(
    (b) => !replaced.has(b.desc),
  );
  const context = mode ? CONTEXT[mode] : "";
  const refused = mode
    ? new Set<object>(defaults.filter((b) => refusedUnfaked(b.desc, mode)).map((b) => b.desc))
    : null;
  // A fake that leaves a host member out would answer it with nothing (the
  // VM reads that as "Invalid JSON"): say it has no stand-in instead.
  const faked = mode
    ? new Set<object>(own.filter((b) => !b.desc.module.startsWith("std/")).map((b) => b.desc))
    : null;
  const bindings = bindHost([...defaults, ...own], {
    unavailable,
    ...(source.modules
      ? { carriedModules: new Set(carriedGenerated(source.modules, source).map((m) => m.path)) }
      : {}),
    ...(refused
      ? {
          refuse: (desc: object) => (refused.has(desc) ? `is not available in ${context}` : null),
        }
      : {}),
    ...(mode === "desktop" || opts.hosts?.refuseMember
      ? {
          refuseMember: (wire: string) =>
            mode === "desktop" && DESKTOP_OWN_REFUSED.has(wire)
              ? `is not available in ${context}`
              : (opts.hosts?.refuseMember?.(wire) ?? null),
        }
      : {}),
    ...(faked
      ? {
          refuseOmitted: (desc: object) =>
            faked.has(desc) ? `has no stand-in in ${context}` : null,
        }
      : {}),
    ...(vmRef
      ? {
          interpretLibrary: (src: string) => {
            if (!vmRef.interpretLibrary) throw new Error("Wren VM cannot interpret a library");
            return vmRef.interpretLibrary(src);
          },
        }
      : {}),
    ...(opts.hosts?.blockCaller ? { blockCaller: opts.hosts.blockCaller } : {}),
    ...(opts.hosts?.onEventError ? { onEventError: opts.hosts.onEventError } : {}),
    ...(opts.hosts?.onBlockSettled ? { onBlockSettled: opts.hosts.onBlockSettled } : {}),
    ...(opts.hosts?.waitingBlocks ? { waitingBlocks: opts.hosts.waitingBlocks } : {}),
    ...(opts.hosts?.onWait ? { onWait: opts.hosts.onWait } : {}),
    ...(opts.hosts?.classes ? { classes: opts.hosts.classes } : {}),
    ...(opts.hosts?.instances ? { instances: opts.hosts.instances } : {}),
    // The embedder's caller as it is, getters kept: a block records it when
    // it is handed over and reads it when it runs (a form's window then).
    caller: () =>
      Object.defineProperties(
        { drawing: vmRef?.drawing ?? null },
        Object.getOwnPropertyDescriptors(opts.hosts?.caller?.() ?? {}),
      ),
    program: makeProgram({
      get title() {
        return opts.program?.title() ?? "";
      },
      get path() {
        return opts.program?.path?.() ?? "";
      },
      ...(opts.program?.source ? { source: opts.program.source } : {}),
      // After the host call that asked returns: ending disposes its VM.
      end: () => void setTimeout(() => vmRef?.end?.(), 0),
    }),
    onWarn: (e) => {
      console.warn("[wren-bindings] callback failed:", e);
    },
  });
  vmRef?.disposers.push(() => {
    bindings.dispose();
  });
  if (vmRef)
    vmRef.interpretStarted = () => {
      bindings.interpretStarted();
    };
  if (vmRef)
    vmRef.interpretEnded = () => {
      bindings.interpretEnded();
    };
  if (vmRef)
    vmRef.debugPaused = (paused) => {
      bindings.debugPaused(paused);
    };
  opts.hosts?.onBindings?.(bindings);
  return bindings;
}
