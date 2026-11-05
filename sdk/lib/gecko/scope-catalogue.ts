// Guest interface names identify L3 routes, not virtual Ethernet port IDs.
// Look up the current registry on EVERY call: numeric IDs expire on rebuild.

const GUEST_SCOPE_NAMES = new Set(["lan", "yorenet", "wan0"]);

export function createScopeIndexLookup(
  getScopes: () => readonly { name: string; index: number }[],
): (name: string) => number {
  return (name) => {
    if (!GUEST_SCOPE_NAMES.has(name)) return 0;
    const matches = getScopes().filter((scope) => scope.name === name);
    if (matches.length !== 1) return 0;
    const match = matches[0];
    if (!match) return 0;
    const index = match.index;
    return Number.isInteger(index) && index > 0 && index <= 0xffffffff ? index : 0;
  };
}
