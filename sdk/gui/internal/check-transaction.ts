import { requiredValue } from "./invariant.ts";
/** Bounded serialization and rollback for shared checkbox/radio transactions.
 * Widget lookup, semantic mutation, and renderer preparation are supplied as
 * closed callbacks by the mounted GUI root in the integration slice. */

export interface PreparedCheckTransactionStage {
  commit(): void;
  rollback(): void;
  /** Runs only after every stage has committed and the transaction is current. */
  publish?(): void;
}

export interface CheckTransactionPlan {
  isCurrent(): boolean;
  prepare(revision: number, register: (stage: PreparedCheckTransactionStage) => void): void;
  commitSemantic(revision: number): void;
  rollbackSemantic(revision: number): void;
  /** Internal accepted-state bookkeeping, before any host publication. */
  committed?(revision: number): void;
  notify?(revision: number): void;
  /** Retire involved mounted lifetimes when rollback cannot restore coherence. */
  retire(error: unknown): void;
  /** Runs after a successful rollback, for plan-local topology cleanup. */
  rollbackComplete?(error: unknown): void;
}

export interface CheckTransactionResult {
  readonly revision: number | null;
  readonly status: "committed" | "committed-stale" | "rejected" | "queued";
}

type QueuedTransaction = {
  readonly plan: CheckTransactionPlan;
  result: CheckTransactionResult | null;
};

export class CheckTransactionCoordinator {
  static readonly MAX_GENERATIONS = 100;
  #revision = 0;
  #draining = false;
  #queue: QueuedTransaction[] = [];

  get revision(): number {
    return this.#revision;
  }

  get busy(): boolean {
    return this.#draining;
  }

  run(plan: CheckTransactionPlan): CheckTransactionResult {
    const queued: QueuedTransaction = { plan, result: null };
    this.#queue.push(queued);
    if (!this.#draining) this.#drain();
    // Reentrant requests intentionally run after the current callback returns.
    return queued.result ?? { revision: null, status: "queued" };
  }

  #drain(): void {
    this.#draining = true;
    let generations = 0;
    try {
      while (this.#queue.length) {
        if (generations++ >= CheckTransactionCoordinator.MAX_GENERATIONS) {
          this.#queue = [];
          throw new Error("Check transaction exceeded 100 reentrant generations");
        }
        const queued = requiredValue(
          this.#queue.shift(),
          "check-transaction.ts: expected this.#queue.shift()",
        );
        queued.result = this.#execute(queued.plan);
      }
    } catch (error) {
      this.#queue = [];
      throw error;
    } finally {
      this.#draining = false;
    }
  }

  #execute(plan: CheckTransactionPlan): CheckTransactionResult {
    const revision = ++this.#revision;
    if (!plan.isCurrent()) return { revision, status: "rejected" };
    const prepared: PreparedCheckTransactionStage[] = [];
    let semanticAttempted = false;
    try {
      plan.prepare(revision, (stage) => prepared.push(stage));
      if (!plan.isCurrent()) throw new StaleCheckTransaction();
      semanticAttempted = true;
      plan.commitSemantic(revision);
      for (const stage of prepared) {
        if (!plan.isCurrent()) throw new StaleCheckTransaction();
        stage.commit();
      }
      if (!plan.isCurrent()) throw new StaleCheckTransaction();
      plan.committed?.(revision);
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      if (semanticAttempted) {
        try {
          plan.rollbackSemantic(revision);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      for (const stage of prepared.reverse()) {
        try {
          stage.rollback();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length === 0) {
        try {
          plan.rollbackComplete?.(error);
        } catch (cleanupError) {
          rollbackErrors.push(cleanupError);
        }
      }
      if (error instanceof StaleCheckTransaction && rollbackErrors.length === 0)
        return { revision, status: "rejected" };
      if (rollbackErrors.length)
        try {
          plan.retire(error);
        } catch (retireError) {
          rollbackErrors.push(retireError);
        }
      if (rollbackErrors.length)
        throw new AggregateError([error, ...rollbackErrors], "Check transaction rollback failed");
      throw error;
    }
    try {
      for (const stage of prepared) {
        if (!plan.isCurrent()) return { revision, status: "committed-stale" };
        stage.publish?.();
      }
    } catch (error) {
      try {
        plan.retire(error);
      } catch (retireError) {
        throw new AggregateError([error, retireError], "Check transaction publication failed");
      }
      throw error;
    }
    if (!plan.isCurrent()) return { revision, status: "committed-stale" };
    plan.notify?.(revision);
    return { revision, status: "committed" };
  }
}

class StaleCheckTransaction extends Error {}
