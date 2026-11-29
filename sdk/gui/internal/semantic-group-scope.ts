/** Revisioned semantic radio membership across mounted roots. Selection and
 * renderer projection transactions live in check-transaction.ts. */

import type { WidgetId } from "../../platform/renderer/types.ts";

declare const scopeBrand: unique symbol;
declare const rootBrand: unique symbol;
let nextScopeNamespace = 1;
const scopeNamespaces = new WeakMap<SemanticGroupScope, string>();

export interface SemanticGroupScope {
  readonly [scopeBrand]: true;
}

export interface MountedGroupRoot {
  readonly [rootBrand]: true;
}

export interface SemanticGroupMember {
  readonly id: WidgetId;
  /** Empty groups are independent singleton radios. */
  readonly group: string;
}

export interface GroupMembershipSnapshot {
  readonly root: MountedGroupRoot;
  readonly revision: number;
  readonly members: readonly SemanticGroupMember[];
}

export interface PreparedGroupMembership {
  readonly revision: number;
  readonly commit: () => void;
  readonly rollback: () => void;
}

export const createSemanticGroupScope = (): SemanticGroupScope => {
  const scope = Object.freeze({}) as SemanticGroupScope;
  scopeNamespaces.set(scope, `semantic-check-scope-${String(nextScopeNamespace++)}`);
  return scope;
};

/** Opaque realization namespace; no semantic scope object crosses the adapter seam. */
export const semanticGroupNamespace = (scope: SemanticGroupScope): string => {
  const namespace = scopeNamespaces.get(scope);
  if (!namespace) throw new Error("unknown semantic group scope");
  return namespace;
};

export const createMountedGroupRoot = (): MountedGroupRoot => Object.freeze({}) as MountedGroupRoot;

type RootRecord = {
  revision: number;
  members: readonly SemanticGroupMember[];
};

type Inflight = {
  token: object;
  revision: number;
  initial: boolean;
  baseRevision: number | null;
};

export class SemanticGroupMembershipRegistry {
  readonly #roots = new Map<SemanticGroupScope, Map<MountedGroupRoot, RootRecord>>();
  readonly #retired = new WeakSet<MountedGroupRoot>();
  readonly #inflight = new WeakMap<MountedGroupRoot, Inflight>();
  readonly #owner = new WeakMap<MountedGroupRoot, SemanticGroupScope>();
  readonly #issuedRevision = new WeakMap<MountedGroupRoot, number>();

  prepareMembership(
    scope: SemanticGroupScope,
    root: MountedGroupRoot,
    members: readonly SemanticGroupMember[],
  ): PreparedGroupMembership {
    return this.#prepare(scope, root, members, true);
  }

  prepareRevision(
    scope: SemanticGroupScope,
    root: MountedGroupRoot,
    members: readonly SemanticGroupMember[],
  ): PreparedGroupMembership {
    return this.#prepare(scope, root, members, false);
  }

  #prepare(
    scope: SemanticGroupScope,
    root: MountedGroupRoot,
    members: readonly SemanticGroupMember[],
    initial: boolean,
  ): PreparedGroupMembership {
    if (this.#retired.has(root)) throw new Error("group root lifetime is retired");
    const owner = this.#owner.get(root);
    if (owner && owner !== scope) throw new Error("group root lifetime already belongs to a scope");
    const current = this.#roots.get(scope)?.get(root);
    if (initial && current) throw new Error("group root lifetime is already mounted or preparing");
    if (!initial && !current) throw new Error("group root lifetime is not mounted");
    if (this.#inflight.has(root))
      throw new Error("group root lifetime is already mounted or preparing");

    const staged = Object.freeze(members.map((member) => Object.freeze({ ...member })));
    const revision = (this.#issuedRevision.get(root) ?? 0) + 1;
    this.#issuedRevision.set(root, revision);
    const token = {};
    this.#inflight.set(root, {
      token,
      revision,
      initial,
      baseRevision: current?.revision ?? null,
    });
    this.#owner.set(root, scope);
    let state: "prepared" | "committed" | "rolled-back" = "prepared";
    const settlePrepared = (): Inflight => {
      if (state !== "prepared") throw new Error("group membership transaction is already settled");
      const inflight = this.#inflight.get(root);
      if (this.#retired.has(root) || inflight?.token !== token)
        throw new Error("group membership transaction is stale");
      this.#inflight.delete(root);
      return inflight;
    };
    return {
      revision,
      commit: () => {
        const inflight = settlePrepared();
        const roots = this.#roots.get(scope) ?? new Map<MountedGroupRoot, RootRecord>();
        const committedRevision = roots.get(root)?.revision ?? null;
        if (committedRevision !== inflight.baseRevision)
          throw new Error("group membership transaction is stale");
        roots.set(root, { revision, members: staged });
        this.#roots.set(scope, roots);
        state = "committed";
      },
      rollback: () => {
        if (state === "rolled-back")
          throw new Error("group membership transaction is already settled");
        if (state === "prepared") {
          const inflight = settlePrepared();
          state = "rolled-back";
          if (inflight.initial) this.#retired.add(root);
          return;
        }
        if (
          this.#retired.has(root) ||
          this.#inflight.has(root) ||
          this.#roots.get(scope)?.get(root)?.revision !== revision
        )
          throw new Error("group membership transaction is stale");
        const roots = this.#roots.get(scope);
        if (!roots) throw new Error("Group transaction lost its committed scope");
        if (initial) {
          roots.delete(root);
          this.#retired.add(root);
        } else {
          if (!current) throw new Error("Group rollback lost its previous root record");
          roots.set(root, current);
        }
        if (roots.size === 0) this.#roots.delete(scope);
        state = "rolled-back";
      },
    };
  }

  snapshot(scope: SemanticGroupScope, root: MountedGroupRoot): GroupMembershipSnapshot | null {
    if (this.#owner.get(root) !== scope) return null;
    const record = this.#roots.get(scope)?.get(root);
    return record ? { root, revision: record.revision, members: record.members } : null;
  }

  snapshots(scope: SemanticGroupScope): readonly GroupMembershipSnapshot[] {
    const snapshots: GroupMembershipSnapshot[] = [];
    for (const [root, record] of this.#roots.get(scope) ?? [])
      snapshots.push({ root, revision: record.revision, members: record.members });
    return snapshots;
  }

  detach(scope: SemanticGroupScope, root: MountedGroupRoot): void {
    if (this.#owner.get(root) !== scope)
      throw new Error("group root lifetime belongs to another scope");
    this.#retired.add(root);
    this.#inflight.delete(root);
    const roots = this.#roots.get(scope);
    roots?.delete(root);
    if (roots?.size === 0) this.#roots.delete(scope);
  }

  members(scope: SemanticGroupScope, group: string): readonly WidgetId[] {
    if (!group) return [];
    const result: WidgetId[] = [];
    for (const record of this.#roots.get(scope)?.values() ?? [])
      for (const member of record.members) if (member.group === group) result.push(member.id);
    return result;
  }

  peers(scope: SemanticGroupScope, member: SemanticGroupMember): readonly WidgetId[] {
    return member.group ? this.members(scope, member.group) : [member.id];
  }
}
