import type { ServiceBinding } from "./bindings/define.ts";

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
