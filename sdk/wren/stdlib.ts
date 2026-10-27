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
// The host side of every generated class is its generated adapter
// (generated/host.ts), bound once per VM; an embedder passes `hosts` to add
// its own classes or answer a descriptor itself (stdlibBindings).

import { hostSource } from "./host-source.ts";
import * as registry from "../system/apps.ts";
import { synthesizeAppClasses } from "../system/scripting/dictionary.ts";
import { STDLIB_FILES, STDLIB_MODULE_FILES } from "./stdlib-files.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { bindHost, type HostBindings } from "./bindings/dispatch.ts";
import { makeProgram } from "../system/program/internal/program.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { VMHosts, VMProgram } from "./types.ts";
import type { DrawingThread } from "../platform/drawing/thread.ts";
import { bindingRuntimeSource, debugDump, emitWrenModule, PLUMBING } from "./bindings/emit-wren.ts";
import { GENERATED_MODULES } from "./generated/index.ts";

/** `localStorage["yore.wren.bindingsDebug"]="1"` dumps the bootstrap and
 *  every module's source, numbered, when the stdlib is first assembled. */
const bindingsDebug = () => readLocalStorage("yore.wren.bindingsDebug") === "1";

/** The module of the per-app verb classes (`import "apps" for Calc`). */
export const APPS_MODULE = "apps";
/** FolderAction's module: its file's path, like a generated module's. */
export const FOLDER_ACTION_MODULE = "wren/stdlib/folder-action";
/** JSON's module (sdk/std/json.wren). */
export const JSON_MODULE = "std/json";
/** Signal's module (sdk/std/signal.wren): the reactive values widgets bind to. */
export const SIGNAL_MODULE = "std/signal";

/** The site root: stdlib-files.ts names repo-relative paths. */
const SITE = new URL("../../", import.meta.url);
const fetchText = (path: string) =>
  fetch(new URL(path, SITE)).then((r) => {
    if (!r.ok) throw new Error(`wren stdlib: ${path} ${r.status}`);
    return r.text();
  });

let cachedSource: string | null = null;
let cachedModules: Record<string, string> | null = null;

/** Every importable module a stdlib program may name (Runtime.modules). */
export function stdlibModuleNames(): string[] {
  return [
    ...GENERATED_MODULES.map((m) => m.path),
    ...Object.keys(STDLIB_MODULE_FILES),
    APPS_MODULE,
  ].sort();
}

export async function loadStdlibSource(): Promise<string> {
  if (cachedSource) return cachedSource;
  const parts = await Promise.all(STDLIB_FILES.map(fetchText));
  const modules = `class RuntimeModules_ {\n  static list { ${JSON.stringify(stdlibModuleNames())} }\n}\n`;
  const classModules: Record<string, string> = {};
  for (const m of GENERATED_MODULES)
    for (const d of m.descriptors) if (d.kind !== "topic") classModules[d.name] = m.path;
  cachedSource = [hostSource(true), ...parts, bindingRuntimeSource(classModules), modules].join(
    "\n",
  );
  if (bindingsDebug()) console.debug(`[wren-bindings] bootstrap\n${debugDump(cachedSource)}`);
  return cachedSource;
}

/** The modules a stdlib VM may import, by name. */
export async function loadStdlibModules(): Promise<Record<string, string>> {
  if (cachedModules) return withAppsModule(cachedModules);
  const out: Record<string, string> = {};
  for (const m of GENERATED_MODULES) out[m.path] = emitWrenModule(m.descriptors, m.path);
  out[FOLDER_ACTION_MODULE] =
    `import "main" for ${PLUMBING.join(", ")}\nimport "system/scripting/bus" for Bus\n\n` +
    (await fetchText(STDLIB_MODULE_FILES[FOLDER_ACTION_MODULE]!));
  for (const [name, file] of Object.entries(STDLIB_MODULE_FILES))
    if (name !== FOLDER_ACTION_MODULE) out[name] = await fetchText(file);
  if (bindingsDebug())
    for (const [name, source] of Object.entries(out))
      console.debug(`[wren-bindings] module "${name}"\n${debugDump(source)}`);
  cachedModules = out;
  return withAppsModule(out);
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
};

/** `VMHosts.refuseUnfaked`'s rule, deny by default and by tier, never by
 *  service name: under it a generated binding that no `hosts.bindings` entry
 *  replaces is refused unless its Wren module is under `std/` (pure: time,
 *  timers, number formats; no effect outside the calling program) or it is
 *  in `ALLOWED_UNFAKED`. Everything else acts on the desktop or the network
 *  (`system/`, `net/`) or opens things on it: windows, popovers, printing,
 *  shares (`gui/`), and markdown/archive (`lib/`) are refused too, harmless
 *  as the last two are. A module answered in the VM's own thread
 *  (`@wren-thread vm`: gui/drawing, std/color, std/font) has no host binding
 *  and so is not affected. A new module is refused with no list to update.
 *
 *  Handle classes need no rule of their own: an instance of a refused
 *  module's class can only come from one of its (refused) constructors or
 *  service functions, or be the embedder's own object (a form's controls,
 *  unmounted in a preview), so their members run only on those. */
function refusedUnfaked(desc: { readonly module: string; readonly name: string }): boolean {
  if (desc.module.startsWith("std/")) return false;
  return !ALLOWED_UNFAKED.has(`${desc.module}:${desc.name}`);
}

/** The refuse rule's exceptions: `<module>:<Class>` of generated bindings the
 *  form boot provably needs, each justified. */
const ALLOWED_UNFAKED: ReadonlySet<string> = new Set<string>([]);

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
  // net/chat, system/sharing: pure string/path predicates
  "Chat.slugifyRoomName",
  "Sharing.isReserved",
]);

const REFUSAL = "is not available in a design preview";
const NO_STAND_IN = "has no stand-in in a design preview";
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
): ServiceBinding {
  const desc = own.desc;
  if (desc.module.startsWith("std/")) return own;
  const real = generated.find((b) => b.desc === desc)?.impl as object | undefined;
  // A binding whose impl IS the generated one shares every member with it:
  // all of them are refused (bar the pure helpers), not none.
  if (!real) return own;
  const walk = (impl: object, twin: object | undefined, path: string): object => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(impl)) {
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
                throw new Error(`${desc.name}.${member} ${REFUSAL}`);
              }
            : value;
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        out[key] = walk(value, other as object | undefined, at);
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
  } = {},
): Promise<HostBindings> {
  const vmRef = opts.vmRef;
  const { GENERATED_BINDINGS } = await import("./generated/host.ts");
  const given = opts.hosts?.bindings ?? [];
  const own = opts.hosts?.refuseUnfaked
    ? given.map((b) => refuseSharedMembers(b, GENERATED_BINDINGS))
    : given;
  const replaced = new Set(own.map((b) => b.desc));
  const defaults: readonly ServiceBinding[] = GENERATED_BINDINGS.filter(
    (b) => !replaced.has(b.desc),
  );
  const refused = opts.hosts?.refuseUnfaked
    ? new Set<object>(defaults.filter((b) => refusedUnfaked(b.desc)).map((b) => b.desc))
    : null;
  // A fake that leaves a host member out would answer it with nothing (the
  // VM reads that as "Invalid JSON"): say it has no stand-in instead.
  const faked = opts.hosts?.refuseUnfaked
    ? new Set<object>(own.filter((b) => !b.desc.module.startsWith("std/")).map((b) => b.desc))
    : null;
  const bindings = bindHost([...defaults, ...own], {
    ...(refused
      ? {
          refuse: (desc: object) => (refused.has(desc) ? REFUSAL : null),
        }
      : {}),
    ...(faked ? { refuseOmitted: (desc: object) => (faked.has(desc) ? NO_STAND_IN : null) } : {}),
    ...(vmRef ? { interpretLibrary: (src: string) => vmRef.interpretLibrary!(src) } : {}),
    ...(opts.hosts?.callbacks ? { callbacks: opts.hosts.callbacks } : {}),
    ...(opts.hosts?.classes ? { classes: opts.hosts.classes } : {}),
    ...(opts.hosts?.instances ? { instances: opts.hosts.instances } : {}),
    caller: () => ({ drawing: vmRef?.drawing ?? null, ...opts.hosts?.caller?.() }),
    program: makeProgram({
      get title() {
        return opts.program?.title() ?? "";
      },
      get path() {
        return opts.program?.path?.() ?? "";
      },
      // After the host call that asked returns: ending disposes its VM.
      end: () => void setTimeout(() => vmRef?.end?.(), 0),
    }),
    onWarn: (e) => console.warn("[wren-bindings] callback failed:", e),
  });
  vmRef?.disposers.push(() => bindings.dispose());
  opts.hosts?.onBindings?.(bindings);
  return bindings;
}
