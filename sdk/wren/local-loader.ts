import { propertyAt } from "../std/record.ts";
// Loads the VM-thread bindings (`@wren-thread vm`, sdk/wren/bindings/local.ts)
// one module at a time, on the module's FIRST call, so a program that never
// draws — or never asks a Color anything — loads none of it.
//
// A `LocalHost_.local` call is synchronous, and a module cannot be imported
// synchronously. So a call into a module not loaded yet throws `LocalMiss`;
// wren_host.c's fn_local sees the miss, suspends the fiber through the async
// host call `LOCAL_LOAD` (ASYNCIFY, like any other host call), which awaits
// `load(module)`, and then makes the call again. Every later call is a hit
// and pays nothing for any of this.
//
// Imports nothing heavy itself: the bindings machinery and each module's
// adapters are dynamic imports made by `load`.
//
// `localStorage["yore.wren.localDebug"]="1"` traces each load (`[wren-local]`).

import type { LocalBindings } from "./bindings/local.ts";
import type { ServiceBinding } from "./bindings/define.ts";
import type { LocalValue } from "./types.ts";

/** The host call fn_local makes to load a module's bindings (its arg). */
export const LOCAL_LOAD = "__local.load";

/** A call into a module whose bindings have not loaded yet. */
export class LocalMiss extends Error {
  /** The module to load; host_call_local reads this field. */
  readonly localMiss: string;
  constructor(module: string) {
    super(`wren: the VM-thread bindings of ${module} are not loaded.`);
    this.localMiss = module;
  }
}

/** The module a member's wire belongs to: `std/color.Color.theme` → `std/color`. */
export function moduleOfWire(wire: string): string {
  const dot = wire.indexOf(".", wire.lastIndexOf("/") + 1);
  return dot < 0 ? wire : wire.slice(0, dot);
}

export type LocalModules = Readonly<Record<string, () => Promise<readonly ServiceBinding[]>>>;

export interface LocalLoader {
  call(args: readonly LocalValue[]): LocalValue;
  binary(wire: string): readonly number[] | null;
  release(id: number): void;
  /** Load `module`'s bindings (once; concurrent callers share the load). */
  load(module: string): Promise<void>;
  /** Modules loaded so far (tests, traces). */
  loaded(): readonly string[];
}

/** `overrides` replace generated bindings with the same descriptor (tests);
 *  they are bound with the first load, or by `ready()` when given. */
export function localLoader(
  modules: LocalModules,
  overrides: readonly ServiceBinding[] = [],
  trace: (message: string) => void = () => {},
): LocalLoader & { ready(): Promise<void> } {
  let bound: LocalBindings | null = null;
  let binding: Promise<LocalBindings> | null = null;
  const loaded = new Set<string>();
  const loading = new Map<string, Promise<void>>();
  const replaced = new Set(overrides.map((b) => b.desc));
  const bindings = () =>
    (binding ??= import("./bindings/local.ts").then(({ bindLocal }) => {
      bound = bindLocal(overrides);
      return bound;
    }));
  return {
    ready: async () => {
      if (overrides.length) await bindings();
    },
    call(args) {
      const wire = args[0];
      if (typeof wire === "string") {
        const module = moduleOfWire(wire);
        if (!loaded.has(module) && propertyAt(modules, module)) throw new LocalMiss(module);
      }
      if (!bound) throw new Error(`wren: nothing in this thread answers ${String(wire)}.`);
      return bound.call(args);
    },
    binary: (wire) => bound?.binary(wire) ?? null,
    release: (id) => bound?.release(id),
    loaded: () => [...loaded],
    load(module) {
      if (loaded.has(module)) return Promise.resolve();
      const loader = propertyAt(modules, module);
      if (!loader) return Promise.reject(new Error(`wren: no VM-thread module ${module}.`));
      let pending = loading.get(module);
      if (!pending) {
        const t0 = performance.now();
        pending = Promise.all([bindings(), loader()]).then(([local, services]) => {
          local.add(services.filter((b) => !replaced.has(b.desc)));
          loaded.add(module);
          trace(`loaded ${module} in ${(performance.now() - t0).toFixed(1)} ms`);
        });
        loading.set(module, pending);
        pending.catch(() => loading.delete(module));
      }
      return pending;
    },
  };
}
