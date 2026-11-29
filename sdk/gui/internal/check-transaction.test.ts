import { describe, expect, test } from "bun:test";
import {
  CheckTransactionCoordinator,
  type CheckTransactionPlan,
  type PreparedCheckTransactionStage,
} from "./check-transaction.ts";

const plan = (
  calls: string[],
  options: {
    current?: () => boolean;
    stages?: PreparedCheckTransactionStage[];
    commitSemantic?: () => void;
    rollbackSemantic?: () => void;
    notify?: () => void;
    retire?: () => void;
  } = {},
): CheckTransactionPlan => ({
  isCurrent: options.current ?? (() => true),
  prepare: (_revision, register) => {
    calls.push("prepare");
    for (const stage of options.stages ?? []) register(stage);
  },
  commitSemantic: () => {
    calls.push("semantic:commit");
    options.commitSemantic?.();
  },
  rollbackSemantic: () => {
    calls.push("semantic:rollback");
    options.rollbackSemantic?.();
  },
  notify: () => {
    calls.push("notify");
    options.notify?.();
  },
  retire: () => options.retire?.(),
});

const stage = (name: string, calls: string[], failCommit = false, failRollback = false) => ({
  commit: () => {
    calls.push(`${name}:commit`);
    if (failCommit) throw new Error(`${name} commit failed`);
  },
  rollback: () => {
    calls.push(`${name}:rollback`);
    if (failRollback) throw new Error(`${name} rollback failed`);
  },
});

describe("CheckTransactionCoordinator", () => {
  test("commits semantic state and prepared roots before notification", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    expect(
      coordinator.run(plan(calls, { stages: [stage("a", calls), stage("b", calls)] })),
    ).toEqual({ revision: 1, status: "committed" });
    expect(calls).toEqual(["prepare", "semantic:commit", "a:commit", "b:commit", "notify"]);
  });

  test("rolls registered preparations back in reverse when later preparation throws", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    const transaction = plan(calls);
    transaction.prepare = (_revision, register) => {
      register(stage("a", calls));
      register(stage("b", calls));
      throw new Error("prepare failed");
    };
    expect(() => coordinator.run(transaction)).toThrow("prepare failed");
    expect(calls).toEqual(["b:rollback", "a:rollback"]);
  });

  test("restores semantic and concrete values after a partial commit", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    expect(() =>
      coordinator.run(plan(calls, { stages: [stage("a", calls), stage("b", calls, true)] })),
    ).toThrow("b commit failed");
    expect(calls).toEqual([
      "prepare",
      "semantic:commit",
      "a:commit",
      "b:commit",
      "semantic:rollback",
      "b:rollback",
      "a:rollback",
    ]);
  });

  test("restores real semantic and two-root projection state after failure", () => {
    const coordinator = new CheckTransactionCoordinator();
    const semantic = { a: false, b: true };
    const rootA = { a: false };
    const rootB = { b: true };
    const previousSemantic = { ...semantic };
    const previousA = { ...rootA };
    const previousB = { ...rootB };
    expect(() =>
      coordinator.run({
        isCurrent: () => true,
        prepare: (_revision, register) => {
          register({
            commit: () => {
              rootA.a = true;
            },
            rollback: () => Object.assign(rootA, previousA),
          });
          register({
            commit: () => {
              rootB.b = false;
              throw new Error("second root failed");
            },
            rollback: () => Object.assign(rootB, previousB),
          });
        },
        commitSemantic: () => Object.assign(semantic, { a: true, b: false }),
        rollbackSemantic: () => Object.assign(semantic, previousSemantic),
        retire: () => {},
      }),
    ).toThrow("second root failed");
    expect(semantic).toEqual(previousSemantic);
    expect(rootA).toEqual(previousA);
    expect(rootB).toEqual(previousB);
  });

  test("rolls back a semantic commit that writes partially before throwing", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    expect(() =>
      coordinator.run(
        plan(calls, {
          commitSemantic: () => {
            calls.push("semantic:partial-write");
            throw new Error("semantic commit failed");
          },
        }),
      ),
    ).toThrow("semantic commit failed");
    expect(calls).toEqual([
      "prepare",
      "semantic:commit",
      "semantic:partial-write",
      "semantic:rollback",
    ]);
  });

  test("reports incoherent topology when rollback cannot restore a prepared root", () => {
    const calls: string[] = [];
    let current = true;
    const coordinator = new CheckTransactionCoordinator();
    let retired = false;
    const transaction = plan(calls, {
      current: () => current,
      stages: [
        {
          commit: () => {
            calls.push("root:commit");
            current = false;
          },
          rollback: () => {
            throw new Error("root lifetime changed");
          },
        },
      ],
      retire: () => {
        retired = true;
      },
    });
    expect(() => coordinator.run(transaction)).toThrow(AggregateError);
    expect(calls).toContain("semantic:rollback");
    expect(calls).not.toContain("notify");
    expect(retired).toBe(true);
  });

  test("queues reentrant authored work until the current notification returns", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    let nestedStatus = "";
    coordinator.run(
      plan(calls, {
        notify: () => {
          nestedStatus = coordinator.run(plan(calls)).status;
          calls.push("outer:return");
        },
      }),
    );
    expect(nestedStatus).toBe("queued");
    expect(calls).toEqual([
      "prepare",
      "semantic:commit",
      "notify",
      "outer:return",
      "prepare",
      "semantic:commit",
      "notify",
    ]);
    expect(coordinator.revision).toBe(2);
  });

  test("publication observes fully committed roots and suppresses stale later publication", () => {
    const calls: string[] = [];
    const state = { semantic: false, first: false, second: false };
    let current = true;
    const coordinator = new CheckTransactionCoordinator();
    const result = coordinator.run(
      plan(calls, {
        current: () => current,
        commitSemantic: () => {
          state.semantic = true;
        },
        rollbackSemantic: () => {
          state.semantic = false;
        },
        stages: [
          {
            commit: () => {
              state.first = true;
            },
            rollback: () => {
              state.first = false;
            },
            publish: () => {
              calls.push(
                `publish:${String(state.semantic)}:${String(state.first)}:${String(state.second)}`,
              );
              current = false;
            },
          },
          {
            commit: () => {
              state.second = true;
            },
            rollback: () => {
              state.second = false;
            },
            publish: () => calls.push("publish:stale"),
          },
        ],
      }),
    );

    expect(result).toEqual({ revision: 1, status: "committed-stale" });
    expect(state).toEqual({ semantic: true, first: true, second: true });
    expect(calls).toEqual(["prepare", "semantic:commit", "publish:true:true:true"]);
  });

  test("bounds runaway reentrant generations and drops the failed drain", () => {
    const coordinator = new CheckTransactionCoordinator();
    const recursive = (): CheckTransactionPlan =>
      plan([], { notify: () => void coordinator.run(recursive()) });
    expect(() => coordinator.run(recursive())).toThrow("exceeded 100 reentrant generations");
    expect(coordinator.run(plan([]))).toEqual({ revision: 101, status: "committed" });
  });

  test("drops queued reentrant work after a transaction failure", () => {
    const calls: string[] = [];
    const coordinator = new CheckTransactionCoordinator();
    expect(() =>
      coordinator.run(
        plan(calls, {
          commitSemantic: () => {
            coordinator.run(plan(["stale"]));
            throw new Error("failed");
          },
        }),
      ),
    ).toThrow("failed");
    expect(coordinator.run(plan(calls))).toEqual({ revision: 2, status: "committed" });
  });
});
