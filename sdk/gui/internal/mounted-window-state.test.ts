import { expect, test } from "bun:test";
import type { WindowFrameProjectionState } from "../../platform/renderer/window-frame-contract.ts";
import type { WidgetId } from "../../platform/renderer/types.ts";
import {
  MountedWindowStateController,
  type MountedWindowStateHooks,
} from "./mounted-window-state.ts";

const initial = (): WindowFrameProjectionState => ({
  visible: false,
  minimized: false,
  active: false,
  closed: false,
  collapsed: false,
  maximized: false,
  attention: false,
  notResponding: false,
  offDesktop: false,
  taskButtonHidden: false,
  pinned: false,
  unsaved: false,
});

function fixture() {
  const trace: string[] = [];
  let current = true;
  let accepted: Readonly<WindowFrameProjectionState> | null = null;
  let acceptedRevision = 0;
  let issuedRevision = 0;
  const behavior: {
    commitError: Error | null;
    rollbackError: Error | null;
    publishError: Error | null;
    commitAcceptedError: Error | null;
    rollbackAcceptedError: Error | null;
    notify: (() => void) | null;
    suspend: (() => void) | null;
  } = {
    commitError: null,
    rollbackError: null,
    publishError: null,
    commitAcceptedError: null,
    rollbackAcceptedError: null,
    notify: null,
    suspend: null,
  };
  const hooks: MountedWindowStateHooks = {
    id: 1 as WidgetId,
    current: () => current,
    issueRevision: () => ++issuedRevision,
    acceptedProjectionRevision: () => acceptedRevision,
    prepare: ({ revision }) => {
      trace.push(`prepare:${String(revision)}`);
      return {
        commit: () => {
          trace.push(`commit:${String(revision)}`);
          if (behavior.commitError) throw behavior.commitError;
        },
        rollback: () => {
          trace.push(`rollback:${String(revision)}`);
          if (behavior.rollbackError) throw behavior.rollbackError;
        },
        publish: () => {
          trace.push(`publish:${String(revision)}`);
          if (behavior.publishError) throw behavior.publishError;
        },
      };
    },
    commitAccepted: (state, revision) => {
      accepted = state;
      acceptedRevision = revision;
      trace.push(`semantic:${String(revision)}`);
      if (behavior.commitAcceptedError) throw behavior.commitAcceptedError;
    },
    rollbackAccepted: (state, revision) => {
      accepted = state;
      acceptedRevision = revision;
      trace.push(`semantic-rollback:${String(revision)}`);
      if (behavior.rollbackAcceptedError) throw behavior.rollbackAcceptedError;
    },
    publishAccepted: (_, revision) => {
      trace.push(`notify:${String(revision)}`);
      behavior.notify?.();
    },
    suspend: ({ revision }) => {
      trace.push(`suspend:${String(revision)}`);
      behavior.suspend?.();
    },
    retire: () => trace.push("retire"),
  };
  const controller = new MountedWindowStateController(hooks);
  return {
    controller,
    hooks,
    behavior,
    trace,
    accepted: () => accepted,
    acceptedRevision: () => acceptedRevision,
    stale: () => {
      current = false;
    },
  };
}

test("commits accepted state before notification and publication", () => {
  const value = fixture();
  const accepted = value.controller.admit(initial()).state;
  expect(accepted).toEqual(initial());
  expect(Object.isFrozen(accepted)).toBe(true);
  expect(value.trace).toEqual([
    "prepare:1",
    "semantic:1",
    "commit:1",
    "notify:1",
    "suspend:1",
    "publish:1",
  ]);
});

test("prepublication failure restores semantic and mechanical state", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.behavior.commitError = new Error("commit");
  expect(() => value.controller.revise({ visible: true })).toThrow("commit");
  expect(value.controller.accepted).toEqual(initial());
  expect(value.accepted()).toEqual(initial());
  expect(value.acceptedRevision()).toBe(1);
  expect(value.trace.slice(-4)).toEqual([
    "semantic:2",
    "commit:2",
    "semantic-rollback:1",
    "rollback:2",
  ]);
});

test("nested semantic notification supersedes the old publication tail", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.behavior.notify = () => {
    value.behavior.notify = null;
    value.controller.revise({ visible: false, minimized: true });
  };
  value.controller.revise({ visible: true });
  expect(value.controller.accepted).toMatchObject({ visible: false, minimized: true });
  expect(value.trace).toEqual([
    "prepare:2",
    "semantic:2",
    "commit:2",
    "notify:2",
    "prepare:3",
    "semantic:3",
    "commit:3",
    "notify:3",
    "suspend:3",
    "publish:3",
  ]);
});

test("nested suspension revision makes skipped old publish a normal completion", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.behavior.suspend = () => {
    value.behavior.suspend = null;
    value.controller.revise({ visible: true });
  };
  value.controller.revise({ minimized: true });
  expect(value.controller.accepted).toMatchObject({ visible: true, minimized: true });
  expect(value.trace.filter((entry) => entry === "publish:2")).toEqual([]);
  expect(value.trace.at(-1)).toBe("publish:3");
});

test("throwing semantic publication still performs current cleanup and publish", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.behavior.notify = () => {
    throw new Error("observer");
  };
  expect(() => value.controller.revise({ minimized: true })).toThrow("observer");
  expect(value.trace).toEqual([
    "prepare:2",
    "semantic:2",
    "commit:2",
    "notify:2",
    "suspend:2",
    "publish:2",
  ]);
  expect(value.controller.accepted?.minimized).toBe(true);
});

test("mechanical publication failure retires current lifetime without rollback", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.behavior.publishError = new Error("publish");
  expect(() => value.controller.revise({ minimized: true })).toThrow("publish");
  expect(value.trace).toEqual([
    "prepare:2",
    "semantic:2",
    "commit:2",
    "notify:2",
    "suspend:2",
    "publish:2",
    "retire",
  ]);
  expect(value.controller.accepted?.minimized).toBe(true);
});

test("revision allocation survives controller recreation for one retained attachment", () => {
  const value = fixture();
  value.controller.admit(initial());
  const replacement = new MountedWindowStateController(value.hooks);
  replacement.admit({ ...initial(), visible: true });
  expect(value.trace).toContain("prepare:2");
  expect(replacement.acceptedRevision).toBe(2);
});

test("failed commit rolls both authorities back independently and a retry advances", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.behavior.commitAcceptedError = new Error("semantic commit");
  expect(() => value.controller.revise({ visible: true })).toThrow("semantic commit");
  expect(value.trace.slice(-2)).toEqual(["semantic-rollback:1", "rollback:2"]);
  value.behavior.commitAcceptedError = null;
  value.controller.revise({ visible: true });
  expect(value.trace).toContain("prepare:3");
  expect(value.controller.acceptedRevision).toBe(3);
});

test("failed rollback retires the current attachment", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.behavior.commitError = new Error("commit");
  value.behavior.rollbackError = new Error("rollback");
  expect(() => value.controller.revise({ minimized: true })).toThrow("commit");
  expect(value.trace.slice(-3)).toEqual(["semantic-rollback:1", "rollback:2", "retire"]);
});

test("stale attachment rejects before revision allocation or prepare", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.stale();
  expect(() => value.controller.revise({ visible: true })).toThrow("stale");
  expect(value.trace).toEqual([]);
});

test("undefined patch members preserve the complete accepted value", () => {
  const value = fixture();
  value.controller.admit(initial());
  const accepted = value.controller.revise({ visible: undefined, active: true }).state;
  expect(accepted.visible).toBe(false);
  expect(accepted.active).toBe(true);
  expect(Object.values(accepted).every((member) => typeof member === "boolean")).toBe(true);
});

test("a null observer throw is preserved while cleanup completes", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  value.behavior.notify = () => {
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/only-throw-error
    throw null;
  };
  let thrown: unknown = "not thrown";
  try {
    value.controller.revise({ minimized: true });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeNull();
  expect(value.trace.at(-1)).toBe("publish:2");
});

test("commit receipt throws preserve the value while current publication completes", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  const sentinel = { receipt: "failed" };
  let thrown: unknown;
  try {
    value.controller.revise({ minimized: true }, undefined, () => {
      value.trace.push("receipt:2");
      // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw sentinel;
    });
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(sentinel);
  expect(value.trace).toEqual([
    "prepare:2",
    "semantic:2",
    "commit:2",
    "receipt:2",
    "notify:2",
    "suspend:2",
    "publish:2",
  ]);
});

test("reentrant commit receipt preserves the newer transition and skips old publication", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.trace.length = 0;
  let oldCurrent = true;
  value.controller.revise({ visible: true }, undefined, (receipt) => {
    value.trace.push("receipt:2");
    value.controller.revise({ visible: false, closed: true });
    oldCurrent = receipt.current();
  });
  expect(oldCurrent).toBe(false);
  expect(value.controller.accepted).toMatchObject({ visible: false, closed: true });
  expect(value.trace).not.toContain("notify:2");
  expect(value.trace).not.toContain("publish:2");
});

test("precommit projection failure supplies no commit receipt", () => {
  const value = fixture();
  value.controller.admit(initial());
  value.behavior.commitError = new Error("commit");
  let receipts = 0;
  expect(() =>
    value.controller.revise({ visible: true }, undefined, () => {
      receipts++;
    }),
  ).toThrow("commit");
  expect(receipts).toBe(0);
});
