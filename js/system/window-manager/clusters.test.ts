// Cluster adapter — PURE prop→attr translation (bun-testable, no DOM).
// The DOM-coupled paths (applyClusterAttrs / getClusterState / closeCascade /
// the carried reflow) are exercised host-side in scripts/visual/clusters-e2e.mjs;
// here we assert the v2-prop → carried-code-attribute mapping is exact.
import { test, expect } from "bun:test";
import { isClustered, resolveClusterAttrs, type ClusterProps } from "./clusters.ts";

// Narrows T | null to T; throws (fails the test) if the value is null.
// Preferred over the `!` non-null-assertion operator because it is an actual
// runtime check: a regression that makes resolveClusterAttrs return null for a
// clustered window surfaces as a meaningful test failure, not a silent
// "undefined is not an object" crash elsewhere in the test body.
function assertNonNull<T>(value: T | null, label: string): T {
  if (value === null) throw new Error(`Expected non-null: ${label}`);
  return value;
}

const base: ClusterProps = { title: "Amp" };

test("isClustered: true only when group is a non-empty string", () => {
  expect(isClustered({})).toBe(false);
  expect(isClustered({ group: "" })).toBe(false);
  expect(isClustered({ group: "amp" })).toBe(true);
});

test("resolveClusterAttrs returns null for a non-clustered window", () => {
  expect(resolveClusterAttrs(base)).toBe(null);
});

test("lead member: name=title, group, group-lead present, no dock topology", () => {
  const r = assertNonNull(
    resolveClusterAttrs({ title: "Amp", group: "amp", groupLead: true }),
    "lead member",
  );
  expect(r.attrs.name).toBe("Amp");
  expect(r.attrs.group).toBe("amp");
  expect(r.attrs["group-lead"]).toBe(""); // present (empty boolean attr)
  // A lead has no dock-to/side/align and is not user-closed.
  expect(r.dataset.dockTo).toBe(null);
  expect(r.dataset.dockSide).toBe(null);
  expect(r.dataset.dockAlign).toBe(null);
  expect(r.dataset.userClosed).toBe(null);
});

test("subordinate member: group-lead removed (null), dock topology stamped", () => {
  const r = assertNonNull(
    resolveClusterAttrs({
      title: "Playlist",
      group: "amp",
      dockTo: "Amp",
      dockSide: "right",
      dockAlign: "start",
    }),
    "subordinate member",
  );
  expect(r.attrs.name).toBe("Playlist");
  expect(r.attrs.group).toBe("amp");
  expect(r.attrs["group-lead"]).toBe(null); // absent for subordinates
  expect(r.dataset.dockTo).toBe("Amp");
  expect(r.dataset.dockSide).toBe("right");
  expect(r.dataset.dockAlign).toBe("start");
});

test("userClosed stamps both data-user-closed and data-closed (carried model)", () => {
  const open = assertNonNull(
    resolveClusterAttrs({
      title: "Viz",
      group: "amp",
      dockTo: "Amp",
      dockSide: "bottom",
    }),
    "open subordinate",
  );
  expect(open.dataset.userClosed).toBe(null);
  expect(open.dataset.closed).toBe(null);
  const closed = assertNonNull(
    resolveClusterAttrs({
      title: "Viz",
      group: "amp",
      dockTo: "Amp",
      dockSide: "bottom",
      userClosed: true,
    }),
    "closed subordinate",
  );
  expect(closed.dataset.userClosed).toBe("1");
  expect(closed.dataset.closed).toBe("1");
});
