import { requiredValue } from "./invariant.ts";
import type {
  CheckControlKind,
  CheckProjectionValue,
  PreparedCheckProjection,
} from "../../platform/renderer/check-control-contract.ts";
import type { WidgetId } from "../../platform/renderer/types.ts";
import { CheckTransactionCoordinator } from "./check-transaction.ts";
import type { CheckTransactionResult } from "./check-transaction.ts";
import {
  SemanticGroupMembershipRegistry,
  type MountedGroupRoot,
  type SemanticGroupMember,
  type SemanticGroupScope,
} from "./semantic-group-scope.ts";

export interface MountedCheckValue extends SemanticGroupMember {
  readonly kind: CheckControlKind;
  readonly checked: boolean;
}

export interface MountedCheckRootContract {
  readonly root: MountedGroupRoot;
  /** Captures attachment/topology/authored revision validity for one transaction. */
  captureValidity(): () => boolean;
  values(): readonly MountedCheckValue[];
  prepareProjection(
    revision: number,
    values: readonly CheckProjectionValue[],
  ): PreparedCheckProjection;
  commitSemantic(revision: number, values: readonly CheckProjectionValue[]): void;
  rollbackSemantic(revision: number, values: readonly CheckProjectionValue[]): void;
  eligible(id: WidgetId): boolean;
  requestFocus(id: WidgetId, complete: (confirmed: boolean) => void, origin?: "tab"): boolean;
  activateRadio(id: WidgetId): void;
  tabCandidates(): readonly {
    id: WidgetId;
    kind: "ordinary" | CheckControlKind;
    group: string;
    checked: boolean;
    tabIndex: number;
  }[];
  invalidateAuthored(id: WidgetId): void;
  retire(error: unknown): void;
}

/** Scope-local mount/membership coordinator. Per-control input policy remains in
 * check-behavior.ts; this class only commits coherent membership/value projections. */
export class MountedCheckController {
  readonly #registry = new SemanticGroupMembershipRegistry();
  readonly #transactions = new CheckTransactionCoordinator();
  readonly #roots = new Map<MountedGroupRoot, MountedCheckRootContract>();
  readonly #committed = new Map<MountedGroupRoot, readonly MountedCheckValue[]>();
  #acceptedRevision = 0;

  constructor(readonly scope: SemanticGroupScope) {}

  get revision(): number {
    return this.#acceptedRevision;
  }

  assertMountAdmission(): void {
    if (this.#transactions.busy)
      throw new Error("reentrant check-root mount is not supported during a transaction");
  }

  mount(root: MountedCheckRootContract): void {
    if (this.#roots.has(root.root)) throw new Error("check root is already mounted");
    this.assertMountAdmission();
    this.#roots.set(root.root, root);
    try {
      this.#commitMembership(root, true);
    } catch (error) {
      this.#roots.delete(root.root);
      throw error;
    }
  }

  revise(
    root: MountedCheckRootContract,
    preferred?: WidgetId,
    notify?: () => void,
  ): CheckTransactionResult {
    if (this.#roots.get(root.root) !== root) throw new Error("check root is not mounted");
    return this.#commitMembership(root, false, preferred, notify);
  }

  detach(root: MountedCheckRootContract): void {
    if (this.#roots.get(root.root) !== root) return;
    this.#roots.delete(root.root);
    this.#committed.delete(root.root);
    this.#registry.detach(this.scope, root.root);
  }

  radioPeers(group: string): readonly { root: MountedCheckRootContract; id: WidgetId }[] {
    if (!group) return [];
    const peers: Array<{ root: MountedCheckRootContract; id: WidgetId }> = [];
    for (const snapshot of this.#registry.snapshots(this.scope)) {
      const root = this.#roots.get(snapshot.root);
      if (!root) continue;
      const values = this.#committed.get(snapshot.root) ?? [];
      for (const member of values)
        if (member.kind === "radio" && member.group === group) peers.push({ root, id: member.id });
    }
    return peers;
  }

  markRadioSelectionIntent(group: string): void {
    for (const peer of this.radioPeers(group)) peer.root.invalidateAuthored(peer.id);
  }

  tabStops(): readonly { root: MountedCheckRootContract; id: WidgetId; tabIndex: number }[] {
    const ordered: Array<{
      root: MountedCheckRootContract;
      value: ReturnType<MountedCheckRootContract["tabCandidates"]>[number];
    }> = [];
    for (const snapshot of this.#registry.snapshots(this.scope)) {
      const root = this.#roots.get(snapshot.root);
      if (!root) continue;
      for (const value of root.tabCandidates()) ordered.push({ root, value });
    }
    const stops: Array<{ root: MountedCheckRootContract; id: WidgetId; tabIndex: number }> = [];
    const representatives = new Map<
      string,
      { root: MountedCheckRootContract; value: (typeof ordered)[number]["value"] }
    >();
    for (const candidate of ordered) {
      if (
        candidate.value.kind !== "radio" ||
        !candidate.value.group ||
        !candidate.root.eligible(candidate.value.id) ||
        candidate.value.tabIndex < 0
      )
        continue;
      const previous = representatives.get(candidate.value.group);
      if (!previous || (!previous.value.checked && candidate.value.checked))
        representatives.set(candidate.value.group, candidate);
    }
    for (const entry of ordered) {
      const { root, value } = entry;
      if (!root.eligible(value.id) || value.tabIndex < 0) continue;
      if (value.kind !== "radio" || !value.group) {
        stops.push({ root, id: value.id, tabIndex: value.tabIndex });
        continue;
      }
      const representative = representatives.get(value.group);
      if (representative?.root === root && representative.value.id === value.id)
        stops.push({ root, id: value.id, tabIndex: value.tabIndex });
    }
    return stops;
  }

  #commitMembership(
    changed: MountedCheckRootContract,
    initial: boolean,
    preferred?: WidgetId,
    notify?: () => void,
  ): CheckTransactionResult {
    const changedValues = freezeValues(changed.values());
    const requestIsCurrent = changed.captureValidity();
    let orderedRoots: MountedCheckRootContract[] = [];
    let valid: Array<() => boolean> = [requestIsCurrent];
    let oldByRoot = new Map<MountedCheckRootContract, readonly MountedCheckValue[]>();
    let desiredByRoot = new Map<MountedCheckRootContract, readonly MountedCheckValue[]>();
    const nextByRoot = new Map<MountedCheckRootContract, readonly CheckProjectionValue[]>();
    let topologyChanged = false;
    const result = this.#transactions.run({
      isCurrent: () => valid.every((isCurrent) => isCurrent()),
      prepare: (revision, register) => {
        const committedIds = new Set((this.#committed.get(changed.root) ?? []).map(({ id }) => id));
        topologyChanged =
          committedIds.size !== changedValues.length ||
          changedValues.some(({ id }) => !committedIds.has(id));
        const membership = changedValues.map(({ id, group }) => ({ id, group }));
        const preparedMembership = initial
          ? this.#registry.prepareMembership(this.scope, changed.root, membership)
          : this.#registry.prepareRevision(this.scope, changed.root, membership);
        register(preparedMembership);
        orderedRoots = this.#registry
          .snapshots(this.scope)
          .map(({ root }) => this.#roots.get(root))
          .filter((root): root is MountedCheckRootContract => Boolean(root));
        if (initial) orderedRoots.push(changed);
        oldByRoot = new Map(
          orderedRoots.map((root) => [
            root,
            this.#committed.get(root.root) ?? freezeValues(root.values()),
          ]),
        );
        desiredByRoot = new Map(oldByRoot);
        desiredByRoot.set(changed, changedValues);
        const previouslyCommitted = this.#committed.get(changed.root) ?? [];
        const previouslyMountedIds = new Set(previouslyCommitted.map(({ id }) => id));
        const newlyJoiningChecked = changedValues
          .filter(
            (value) =>
              value.kind === "radio" && value.checked && !previouslyMountedIds.has(value.id),
          )
          .map(({ id }) => id);
        const explicitPreferred = preferred === undefined ? [] : [preferred];
        const normalized = normalize([...desiredByRoot.values()].flat(), [
          ...newlyJoiningChecked,
          ...explicitPreferred,
        ]);
        nextByRoot.clear();
        for (const root of orderedRoots) {
          const values = requiredValue(
            desiredByRoot.get(root),
            "mounted-check-controller.ts: expected desiredByRoot.get(root)",
          );
          nextByRoot.set(
            root,
            values.map((value) => ({
              id: value.id,
              group: value.group || null,
              checked: normalized.get(value.id) ?? value.checked,
            })),
          );
        }
        valid = [requestIsCurrent, ...orderedRoots.map((root) => root.captureValidity())];
        for (const root of orderedRoots) {
          const next = requiredValue(
            nextByRoot.get(root),
            "mounted-check-controller.ts: expected nextByRoot.get(root)",
          );
          const old = requiredValue(
            oldByRoot.get(root),
            "mounted-check-controller.ts: expected oldByRoot.get(root)",
          );
          if (next.length || old.length) register(root.prepareProjection(revision, next));
        }
      },
      commitSemantic: (revision) => {
        for (const root of orderedRoots)
          root.commitSemantic(
            revision,
            requiredValue(
              nextByRoot.get(root),
              "mounted-check-controller.ts: expected nextByRoot.get(root)",
            ),
          );
      },
      rollbackSemantic: (revision) => {
        for (const root of [...orderedRoots].reverse())
          root.rollbackSemantic(
            revision,
            requiredValue(
              oldByRoot.get(root),
              "mounted-check-controller.ts: expected oldByRoot.get(root)",
            ).map((value) => ({
              id: value.id,
              group: value.group || null,
              checked: value.checked,
            })),
          );
      },
      retire: (error) => {
        for (const root of orderedRoots) root.retire(error);
      },
      rollbackComplete: (error) => {
        if (!initial && topologyChanged) changed.retire(error);
      },
      committed: () => {
        this.#acceptedRevision = this.#transactions.revision;
        for (const root of orderedRoots) {
          const values = requiredValue(
            nextByRoot.get(root),
            "mounted-check-controller.ts: expected nextByRoot.get(root)",
          );
          this.#committed.set(
            root.root,
            freezeValues(
              values.map((value) => ({
                ...value,
                group: value.group ?? "",
                kind:
                  requiredValue(
                    desiredByRoot.get(root),
                    "mounted-check-controller.ts: expected desiredByRoot.get(root)",
                  ).find(({ id }) => id === value.id)?.kind ?? "checkbox",
              })),
            ),
          );
        }
      },
      notify: () => notify?.(),
    });
    if (result.status === "rejected") {
      if (initial) this.#roots.delete(changed.root);
      throw new Error("check membership transaction became stale");
    }
    return result;
  }
}

const controllers = new WeakMap<SemanticGroupScope, MountedCheckController>();

export function mountedCheckControllerFor(scope: SemanticGroupScope): MountedCheckController {
  let controller = controllers.get(scope);
  if (!controller) {
    controller = new MountedCheckController(scope);
    controllers.set(scope, controller);
  }
  return controller;
}

const freezeValues = (values: readonly MountedCheckValue[]): readonly MountedCheckValue[] =>
  Object.freeze(values.map((value) => Object.freeze({ ...value })));

function normalize(
  values: readonly MountedCheckValue[],
  preferred: readonly WidgetId[] = [],
): ReadonlyMap<WidgetId, boolean> {
  const winners = new Map<string, WidgetId>();
  for (const value of values)
    if (value.kind === "radio" && value.group && value.checked) winners.set(value.group, value.id);
  for (const preferredId of preferred) {
    const preferredValue = values.find(({ id }) => id === preferredId);
    if (preferredValue?.kind === "radio" && preferredValue.group && preferredValue.checked)
      winners.set(preferredValue.group, preferredValue.id);
  }
  const result = new Map<WidgetId, boolean>();
  for (const value of values)
    result.set(
      value.id,
      value.kind === "radio" && value.group ? winners.get(value.group) === value.id : value.checked,
    );
  return result;
}
