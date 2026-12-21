import type { AnyDesc, ServiceBinding } from "./bindings/define.ts";

/** One generated Wren module: its path (`gui/toolkit`), the TypeScript file it
 *  was generated from, and its classes' descriptors. */
export interface GeneratedModule {
  readonly path: string;
  readonly file: string;
  readonly descriptors: readonly AnyDesc[];
}

/** Caller-side generated implementations offered by one VM-owning realm.
 * Descriptors/module sources and the real VM-local loader are independent.
 * A reduced source must supply the caller-side host constructors of every
 * class/value reachable from its bindings: returning a handle makes its
 * instance methods available, but does not implement its constructor. */
export interface GeneratedBindingsSource {
  readonly name: string;
  /** A complete source supplies the real baseline for every generated host
   * adapter, including services a sandbox's fakes may replace. */
  readonly complete: boolean;
  /** The generated Wren modules a packaged program carries (hand-written
   * library modules may be named too; they always come along). Absent: every
   * generated module. Present: only these are served, listed by
   * `Runtime.modules` and loaded for an arriving class; an import of any
   * other generated module fails with "<module> is not available in a
   * standalone app", and a handle crosses as its nearest class in a carried
   * module. */
  readonly modules?: readonly string[];
  /** The generated modules this source serves, with their descriptors:
   * every one, or only the carried ones of a packaged program. What builds
   * the stdlib and names a class reads them here, so a packaged program's
   * graph holds no descriptor of a module it does not carry. */
  readonly generated: readonly GeneratedModule[];
  /** Every generated module's path in the desktop library, served or not:
   * an import of one this source does not serve is refused by name. */
  readonly libraryModules: readonly string[];
  load(): Promise<readonly ServiceBinding[]>;
}

let current: GeneratedBindingsSource | null = null;

export function hasGeneratedBindingsSource(): boolean {
  return current !== null;
}

export function generatedBindingsSource(): GeneratedBindingsSource {
  if (!current) throw new Error("unavailable: generated Wren bindings in this realm");
  return current;
}

/** A source owns no VM resources. A VM captures it before loading and owns
 * its resulting bindings; releasing the source prevents new acquisitions,
 * without disposing existing VMs or changing an in-flight load. */
export function bindGeneratedBindingsSource(source: GeneratedBindingsSource): () => void {
  if (current) throw new Error("Generated Wren bindings are already bound");
  current = source;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === source) current = null;
  };
}
