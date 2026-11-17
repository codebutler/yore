import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import type { CheckProjectionValue } from "../../platform/renderer/check-control-contract.ts";
import {
  MountedCheckController,
  type MountedCheckRootContract,
  type MountedCheckValue,
} from "./mounted-check-controller.ts";
import { createMountedGroupRoot, createSemanticGroupScope } from "./semantic-group-scope.ts";

function root(
  initial: readonly MountedCheckValue[],
  log: string[],
  failCommit = false,
  valid = true,
): MountedCheckRootContract & {
  state: CheckProjectionValue[];
  projection: CheckProjectionValue[];
  failCommit: boolean;
  onPublish?: () => void;
  setValues(values: readonly MountedCheckValue[]): void;
} {
  const kinds = new Map(initial.map(({ id, kind }) => [id, kind]));
  const value = {
    root: createMountedGroupRoot(),
    state: initial.map(({ id, checked, group }) => ({ id, checked, group: group || null })),
    projection: initial.map(({ id, checked, group }) => ({ id, checked, group: group || null })),
    captureValidity: () => () => valid,
    values: () =>
      value.state.map((state) => ({
        ...state,
        group: state.group ?? "",
        kind: requiredFixtureValue(
          kinds.get(state.id),
          "sdk/gui/internal/mounted-check-controller.test.ts requires kinds.get(state.id)",
        ),
      })),
    prepareProjection: (_revision: number, next: readonly CheckProjectionValue[]) => {
      const previous = value.projection.map((item) => ({ ...item }));
      return {
        commit: () => {
          log.push(`commit-${String(initial[0].id)}`);
          if (value.failCommit) throw new Error("projection failed");
          value.projection = next.map((item) => ({ ...item }));
        },
        rollback: () => {
          log.push(`rollback-${String(initial[0].id)}`);
          value.projection = previous;
        },
        publish: () => {
          log.push(`publish-${String(initial[0].id)}`);
          value.onPublish?.();
        },
      };
    },
    commitSemantic: (_revision: number, next: readonly CheckProjectionValue[]) => {
      value.state = next.map((item) => ({ ...item }));
    },
    rollbackSemantic: (_revision: number, previous: readonly CheckProjectionValue[]) => {
      value.state = previous.map((item) => ({ ...item }));
    },
    eligible: () => true,
    requestFocus: (_id: number, complete: (confirmed: boolean) => void) => {
      complete(true);
      return true;
    },
    activateRadio: () => {},
    tabCandidates: () => value.values().map((member) => ({ ...member, tabIndex: 0 })),
    invalidateAuthored: () => {},
    retire: () => log.push(`retire-${String(initial[0].id)}`),
    failCommit,
    onPublish: undefined as (() => void) | undefined,
    setValues: (values: readonly MountedCheckValue[]) => {
      for (const item of values) kinds.set(item.id, item.kind);
      value.state = values.map(({ id, checked, group }) => ({
        id,
        checked,
        group: group || null,
      }));
    },
  };
  return value;
}

test("mounted check controller normalizes a new cross-root radio before publishing", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const first = root([{ id: 1 as never, kind: "radio", group: "g", checked: true }], log);
  const second = root([{ id: 2 as never, kind: "radio", group: "g", checked: true }], log);
  controller.mount(first);
  log.length = 0;
  controller.mount(second);

  expect(first.state[0].checked).toBe(false);
  expect(second.state[0].checked).toBe(true);
  expect(first.projection[0].checked).toBe(false);
  expect(second.projection[0].checked).toBe(true);
  expect(log).toEqual(["commit-1", "commit-2", "publish-1", "publish-2"]);
});

test("new checked members win in incoming order while existing reorders preserve selection", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const incumbent = { id: 1 as never, kind: "radio" as const, group: "g", checked: true };
  const mounted = root([incumbent], log);
  controller.mount(mounted);
  const incomingA = { id: 2 as never, kind: "radio" as const, group: "g", checked: true };
  const incomingB = { id: 3 as never, kind: "radio" as const, group: "g", checked: true };
  mounted.setValues([incomingA, incomingB, incumbent]);
  controller.revise(mounted);
  expect(mounted.state.map(({ id, checked }) => [id, checked])).toEqual([
    [incomingA.id, false],
    [incomingB.id, true],
    [incumbent.id, false],
  ]);

  const accepted = mounted.values();
  mounted.setValues(
    [incumbent.id, incomingB.id, incomingA.id].map((id) =>
      requiredFixtureValue(
        accepted.find((value) => value.id === id),
        "new checked members win in incoming order while existing reorders preserve selection requires accepted.find((value) => value.id === id)",
      ),
    ),
  );
  controller.revise(mounted);
  expect(mounted.state.find(({ id }) => id === incomingB.id)?.checked).toBe(true);
  expect(mounted.state.find(({ id }) => id === incumbent.id)?.checked).toBe(false);
});

test("mounted check controller restores every root when a later projection fails", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const first = root([{ id: 1 as never, kind: "radio", group: "g", checked: true }], log);
  controller.mount(first);
  log.length = 0;
  const second = root([{ id: 2 as never, kind: "radio", group: "g", checked: true }], log, true);
  expect(() => {
    controller.mount(second);
  }).toThrow("projection failed");
  expect(first.state[0].checked).toBe(true);
  expect(first.projection[0].checked).toBe(true);
  expect(log).toContain("rollback-1");
  expect(log.some((entry) => entry.startsWith("publish"))).toBe(false);
});

test("a stale initial mount rolls its staged membership back without disturbing a peer", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const first = root([{ id: 1 as never, kind: "radio", group: "g", checked: true }], log);
  controller.mount(first);
  const stale = root(
    [{ id: 2 as never, kind: "radio", group: "g", checked: true }],
    log,
    false,
    false,
  );

  expect(() => {
    controller.mount(stale);
  }).toThrow("became stale");

  expect(first.state[0].checked).toBe(true);
  expect(stale.state[0].checked).toBe(true);
  expect(log.filter((entry) => entry.startsWith("commit"))).toHaveLength(1);
});

test("queued authored revisions capture intent and run against the preceding committed value", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const checkbox = root([{ id: 1 as never, kind: "checkbox", group: "", checked: false }], log);
  controller.mount(checkbox);
  checkbox.state[0] = { ...checkbox.state[0], checked: true };
  checkbox.onPublish = () => {
    checkbox.onPublish = undefined;
    checkbox.state[0] = { ...checkbox.state[0], checked: false };
    controller.revise(checkbox);
  };

  controller.revise(checkbox);

  expect(checkbox.state[0].checked).toBe(false);
  expect(log.filter((entry) => entry === "commit-1").length).toBe(3);
});

test("a failed dynamic membership revision restores the prior committed group", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const radio = root([{ id: 1 as never, kind: "radio", group: "old", checked: true }], log);
  controller.mount(radio);
  radio.state[0] = { ...radio.state[0], group: "new" };
  radio.failCommit = true;

  expect(() => controller.revise(radio, radio.state[0].id)).toThrow("projection failed");
  expect(radio.state[0]).toEqual({ id: 1, checked: true, group: "old" });
  expect(radio.projection[0]).toEqual({ id: 1, checked: true, group: "old" });
});

test("a failed newly admitted member retires only its incoherent root", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const peer = root([{ id: 1 as never, kind: "radio", group: "g", checked: true }], log);
  const changed = root([{ id: 2 as never, kind: "radio", group: "other", checked: false }], log);
  controller.mount(peer);
  controller.mount(changed);
  changed.setValues([
    ...changed.values(),
    { id: 3 as never, kind: "radio", group: "g", checked: true },
  ]);
  changed.failCommit = true;

  expect(() => controller.revise(changed)).toThrow("projection failed");
  expect(peer.state[0].checked).toBe(true);
  expect(log).toContain("retire-2");
  expect(log).not.toContain("retire-1");
});

test("a queued failed admission retires the queued plan's root", () => {
  const log: string[] = [];
  const controller = new MountedCheckController(createSemanticGroupScope());
  const peer = root([{ id: 1 as never, kind: "radio", group: "g", checked: true }], log);
  const changed = root([{ id: 2 as never, kind: "radio", group: "other", checked: false }], log);
  controller.mount(peer);
  controller.mount(changed);
  peer.onPublish = () => {
    peer.onPublish = undefined;
    changed.setValues([
      ...changed.values(),
      { id: 3 as never, kind: "radio", group: "g", checked: true },
    ]);
    changed.failCommit = true;
    controller.revise(changed);
  };

  expect(() => controller.revise(peer)).toThrow("projection failed");
  expect(log).toContain("retire-2");
  expect(log).not.toContain("retire-1");
});
