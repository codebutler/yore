/**
 * Virtual network guest naming, reachability policy, and address-learning types.
 *
 * @wren-hidden
 */

export { registerVmName } from "./internal/vm-names.ts";
export * from "./internal/reach-policy.ts";
export type { AddrLearnEntry } from "./internal/addr-learn.ts";
