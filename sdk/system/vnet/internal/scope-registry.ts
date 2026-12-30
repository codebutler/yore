/** Stable L3 names with numeric indexes valid only for one stack lifetime. */
export type HostScopeName = "lan" | "yorenet" | "tailscale" | "wan";

export interface HostScope {
  readonly name: HostScopeName;
  readonly index: number;
}

/** Scope failures retain a portable symbolic code until the embedder maps it to libc. */
export class HostScopeError extends Error {
  constructor(
    message: string,
    readonly code: "EINVAL" | "ENODEV",
  ) {
    super(message);
    this.name = "HostScopeError";
  }
}

// Never reuse an index while this JS process is alive: a saved index from a
// disposed stack must not silently select an interface on the next stack.
let nextIndex = 1;

export class HostScopeRegistry<Interface> {
  #interfaces = new Map<number, Interface>();
  #scopes: HostScope[] = [];

  add(name: HostScopeName, netInterface: Interface): number {
    if (this.#scopes.some((scope) => scope.name === name)) {
      throw new Error(`vnet: duplicate scope ${name}`);
    }
    if (nextIndex > 0xffffffff) throw new Error("vnet: scope indexes exhausted");
    const index = nextIndex++;
    this.#interfaces.set(index, netInterface);
    this.#scopes.push({ name, index });
    return index;
  }

  list(): readonly HostScope[] {
    return this.#scopes.map((scope) => ({ ...scope }));
  }

  interfaces(): readonly Interface[] {
    return [...this.#interfaces.values()];
  }

  resolve(index: number): Interface {
    if (!Number.isInteger(index) || index < 1 || index > 0xffffffff) {
      throw new HostScopeError(`vnet: invalid scope index ${String(index)}`, "EINVAL");
    }
    const netInterface = this.#interfaces.get(index);
    if (!netInterface) {
      throw new HostScopeError(`vnet: unknown or stale scope index ${String(index)}`, "ENODEV");
    }
    return netInterface;
  }

  retire(): void {
    this.#interfaces.clear();
    this.#scopes = [];
  }
}
