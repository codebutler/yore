import { describe, expect, test } from "bun:test";
import type { WidgetId } from "../../platform/renderer/types.ts";
import {
  createMountedGroupRoot,
  createSemanticGroupScope,
  SemanticGroupMembershipRegistry,
} from "./semantic-group-scope.ts";

const id = (value: number) => value as WidgetId;

describe("semantic group scope", () => {
  test("two mounted roots can intentionally share one scope in committed tree order", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const rootA = createMountedGroupRoot();
    const rootB = createMountedGroupRoot();
    registry.prepareMembership(scope, rootA, [{ id: id(1), group: "quality" }]).commit();
    registry
      .prepareMembership(scope, rootB, [
        { id: id(2), group: "other" },
        { id: id(3), group: "quality" },
      ])
      .commit();
    expect(registry.members(scope, "quality")).toEqual([id(1), id(3)]);
  });

  test("equal group names in separate scopes never couple", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const left = createSemanticGroupScope();
    const right = createSemanticGroupScope();
    registry
      .prepareMembership(left, createMountedGroupRoot(), [{ id: id(1), group: "quality" }])
      .commit();
    registry
      .prepareMembership(right, createMountedGroupRoot(), [{ id: id(2), group: "quality" }])
      .commit();
    expect(registry.members(left, "quality")).toEqual([id(1)]);
    expect(registry.members(right, "quality")).toEqual([id(2)]);
  });

  test("failed mount rollback never exposes staged members or disturbs an existing peer", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    registry
      .prepareMembership(scope, createMountedGroupRoot(), [{ id: id(1), group: "quality" }])
      .commit();
    const failed = registry.prepareMembership(scope, createMountedGroupRoot(), [
      { id: id(2), group: "quality" },
    ]);
    expect(registry.members(scope, "quality")).toEqual([id(1)]);
    failed.rollback();
    expect(registry.members(scope, "quality")).toEqual([id(1)]);
  });

  test("detach retires a root lifetime and a fresh root can mount independently", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const oldRoot = createMountedGroupRoot();
    registry.prepareMembership(scope, oldRoot, [{ id: id(1), group: "quality" }]).commit();
    registry.detach(scope, oldRoot);
    expect(registry.members(scope, "quality")).toEqual([]);
    expect(() => registry.prepareMembership(scope, oldRoot, [])).toThrow("retired");
    registry
      .prepareMembership(scope, createMountedGroupRoot(), [{ id: id(2), group: "quality" }])
      .commit();
    expect(registry.members(scope, "quality")).toEqual([id(2)]);
  });

  test("detach invalidates pending work and concurrent preparation cannot overwrite it", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    const pending = registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]);
    expect(() => registry.prepareMembership(scope, root, [])).toThrow("preparing");
    registry.detach(scope, root);
    expect(() => {
      pending.commit();
    }).toThrow("stale");
    expect(registry.members(scope, "quality")).toEqual([]);
  });

  test("one root lifetime cannot belong to two scopes", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const root = createMountedGroupRoot();
    registry.prepareMembership(createSemanticGroupScope(), root, []).commit();
    expect(() => registry.prepareMembership(createSemanticGroupScope(), root, [])).toThrow(
      "belongs to a scope",
    );
  });

  test("dynamic membership revisions commit atomically and rollback preserves the prior snapshot", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]).commit();
    const revision = registry.prepareRevision(scope, root, [
      { id: id(1), group: "other" },
      { id: id(2), group: "quality" },
    ]);
    expect(revision.revision).toBe(2);
    expect(registry.members(scope, "quality")).toEqual([id(1)]);
    revision.rollback();
    expect(registry.snapshot(scope, root)).toEqual({
      root,
      revision: 1,
      members: [{ id: id(1), group: "quality" }],
    });
  });

  test("a committed dynamic revision replaces membership without changing root order", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const first = createMountedGroupRoot();
    const second = createMountedGroupRoot();
    registry.prepareMembership(scope, first, [{ id: id(1), group: "quality" }]).commit();
    registry.prepareMembership(scope, second, [{ id: id(2), group: "quality" }]).commit();
    registry
      .prepareRevision(scope, first, [
        { id: id(3), group: "quality" },
        { id: id(4), group: "quality" },
      ])
      .commit();
    expect(registry.members(scope, "quality")).toEqual([id(3), id(4), id(2)]);
  });

  test("unnamed radios are independent singleton peers across direct mounted roots", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const first = createMountedGroupRoot();
    const second = createMountedGroupRoot();
    const unnamedA = { id: id(1), group: "" };
    const unnamedB = { id: id(2), group: "" };
    registry.prepareMembership(scope, first, [unnamedA]).commit();
    registry.prepareMembership(scope, second, [unnamedB]).commit();
    expect(registry.members(scope, "")).toEqual([]);
    expect(registry.peers(scope, unnamedA)).toEqual([id(1)]);
    expect(registry.peers(scope, unnamedB)).toEqual([id(2)]);
  });

  test("a stale dynamic transaction cannot overwrite a detached lifetime", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]).commit();
    const pending = registry.prepareRevision(scope, root, [{ id: id(2), group: "quality" }]);
    registry.detach(scope, root);
    expect(() => {
      pending.commit();
    }).toThrow("stale");
    expect(registry.members(scope, "quality")).toEqual([]);
  });

  test("a committed revision can roll back after a later projection failure", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    const initial = registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]);
    initial.commit();
    const dynamic = registry.prepareRevision(scope, root, [{ id: id(2), group: "quality" }]);
    dynamic.commit();
    expect(registry.members(scope, "quality")).toEqual([id(2)]);
    dynamic.rollback();
    expect(registry.members(scope, "quality")).toEqual([id(1)]);
  });

  test("issued revisions remain monotonic across rollback and reject ABA rollback", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]).commit();
    const rolledBack = registry.prepareRevision(scope, root, [{ id: id(2), group: "quality" }]);
    rolledBack.commit();
    rolledBack.rollback();
    const current = registry.prepareRevision(scope, root, [{ id: id(3), group: "quality" }]);
    expect(current.revision).toBe(3);
    current.commit();
    expect(() => {
      rolledBack.rollback();
    }).toThrow("already settled");
    expect(registry.members(scope, "quality")).toEqual([id(3)]);
  });

  test("an older committed revision cannot roll back across a newer preparation", () => {
    const registry = new SemanticGroupMembershipRegistry();
    const scope = createSemanticGroupScope();
    const root = createMountedGroupRoot();
    registry.prepareMembership(scope, root, [{ id: id(1), group: "quality" }]).commit();
    const older = registry.prepareRevision(scope, root, [{ id: id(2), group: "quality" }]);
    older.commit();
    const newer = registry.prepareRevision(scope, root, [{ id: id(3), group: "quality" }]);
    expect(() => {
      older.rollback();
    }).toThrow("stale");
    newer.commit();
    expect(registry.snapshot(scope, root)?.revision).toBe(3);
    expect(registry.members(scope, "quality")).toEqual([id(3)]);
  });
});
