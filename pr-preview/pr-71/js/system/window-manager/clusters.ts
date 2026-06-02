// Cluster + dock adapter (Phase 1, Task 8 Step 6).
//
// Thin binding layer between the pc-ui v2 `Window` widget's reactive prop
// surface (group / groupLead / dockTo / dockSide / dockAlign / userClosed) and
// the carried-from-v1 `js/window-clusters.js` cluster ALGORITHM (drag-together
// math, edge-snap, reflow, cycle guard, cb-docks:<group> / cb-open:<group>
// persistence). The algorithm is byte-for-byte v1; this adapter only translates
// between v2 prop names and the DOM attribute shape the carried code reads.
//
// HOST REALM: lives under js/system/** (DOM permitted). App/widget code never
// imports this — the Window WIDGET impl (js/lib/pc-ui-dom/widgets/window.ts)
// calls `applyClusterAttrs` from its host-side `_mount` wiring; the carried
// reflow is driven by the window-manager's `reflowCluster` bridge.
//
// THE CARRIED-CODE CONTRACT (why this adapter exists). window-clusters.js
// queries `document.querySelectorAll('cb-window[group="X"]')` and reads
// `getAttribute("name")` + `group-lead` + `data-dock-*` off each member. v2
// windows are realized by the renderer, so the Window widget renders CLUSTERED
// frames with tag `cb-window` (non-clustered windows stay `<div>`) and this
// adapter stamps the v2 props onto exactly those attributes. Importing this
// module also runs window-clusters.js's top-level `registerReflowCluster(...)`
// side-effect, wiring the carried reflow into the window-manager so
// activate()/drag co-reflow the cluster.
//
// SHADOW-DOM CAVEAT (deferred to Phase 8 / Amp). The carried `document.query*`
// can only see cluster frames that live in the SAME queryable scope. v2's boot
// mounts each app into its own shadow root, so multi-window cluster reflow
// across that boundary is an Amp-port (Phase 8) concern — the plan defers full
// validation there. Phase 1 wires the prop→attr binding + a 2-window smoke
// (scripts/visual/clusters-e2e.mjs) that drives the adapter host-side.

import { reflowCluster as carriedReflow } from "/js/window-clusters.js";
// The import above also executes window-clusters.js's module-level
// `registerReflowCluster(reflowCluster)`, binding the carried reflow into the
// window-manager (./index.ts). Re-exported here for callers that reflow
// explicitly (resize, restore) without going through activation.
export { carriedReflow as reflowCluster };
export {
  findDockTarget,
  collectDockSubtree,
  isDescendantOf,
  ensureDefaultDocks,
  saveClusterDocks,
  restoreClusterDocks,
  saveClusterOpenState,
  restoreClusterOpenState,
  dockTitle,
} from "/js/window-clusters.js";

// The subset of Window props this adapter consumes. (The full WindowProps lives
// in the Window widget; the adapter only needs the cluster/dock fields + the
// identity title that becomes the carried `name` attribute.)
export interface ClusterProps {
  title: string;
  group?: string;
  groupLead?: boolean;
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";
  userClosed?: boolean;
}

// Whether a window participates in a cluster (drives the `cb-window` frame tag
// in the Window widget so the carried selectors can find it).
export function isClustered(props: { group?: string }): boolean {
  return props.group != null && props.group !== "";
}

// The carried-code attribute shape for a clustered window, computed PURELY from
// the v2 props (no DOM). Bun-testable in isolation (clusters.test.ts) so the
// prop→attr translation is covered without a browser. `attrs` are setAttribute
// targets (name/group/group-lead); `dataset` are camelCase data-* targets the
// element's `.dataset` exposes (dockTo → data-dock-to, etc.). A value of `null`
// means "remove this attr". Returns null for a non-clustered window.
export interface ResolvedClusterAttrs {
  attrs: Record<string, string | null>;
  dataset: Record<string, string | null>;
}

export function resolveClusterAttrs(props: ClusterProps): ResolvedClusterAttrs | null {
  if (!isClustered(props)) return null;
  // isClustered() guarantees group is a non-empty string; default to "" to
  // satisfy strict-null without a non-null assertion.
  const group = props.group ?? "";
  return {
    attrs: {
      // `name` is the carried cluster identity (= manifest title); `group` ties
      // members together; `group-lead` marks the reflow root + task-button owner.
      name: props.title,
      group,
      "group-lead": props.groupLead ? "" : null,
    },
    dataset: {
      // Dock topology (subordinates only). dockTo refs a sibling/lead's `name`.
      dockTo: props.dockTo ?? null,
      dockSide: props.dockSide ?? null,
      dockAlign: props.dockAlign ?? null,
      // userClosed: the user explicitly hid this subordinate panel. Mirrors the
      // carried open/closed persistence model (data-user-closed + data-closed).
      userClosed: props.userClosed ? "1" : null,
      closed: props.userClosed ? "1" : null,
    },
  };
}

// Stamp the resolved cluster/dock attrs onto the realized frame as the attribute
// shape window-clusters.js reads. Idempotent — safe to re-run on prop change.
// Called from the Window widget's host-side `_mount` (frame is a `cb-window`
// element when clustered, so the carried `cb-window[group]` selectors match).
export function applyClusterAttrs(frame: HTMLElement, props: ClusterProps): void {
  const resolved = resolveClusterAttrs(props);
  if (!resolved) return;
  for (const [name, value] of Object.entries(resolved.attrs)) {
    if (value === null) frame.removeAttribute(name);
    else frame.setAttribute(name, value);
  }
  for (const [key, value] of Object.entries(resolved.dataset)) {
    if (value === null) delete frame.dataset[key];
    else frame.dataset[key] = value;
  }
}

// ── Reactive read-only cluster state (pc-os/window `getCluster`) ────────────
// Snapshot the current membership + dock layout of a group, identified by the
// carried `name`/`group`/`group-lead`/`data-dock-*` attributes the Window
// widget stamps. Spec §pc-os/window ClusterState. Read-only — Amp (Phase 8)
// queries this to drive its dock-target chain. Returns null lead + empty
// members when the group has no realized windows yet.
export interface ClusterMember {
  name: string;
  dockTo?: string;
  dockSide?: "top" | "bottom" | "left" | "right";
  dockAlign?: "start" | "center" | "end";
  rect: { x: number; y: number; width: number; height: number };
  minimized: boolean;
}
export interface ClusterState {
  lead: { name: string } | null;
  members: ClusterMember[];
}

// Validate a dataset string against a fixed union. Returns the value when it
// is one of the allowed members, otherwise undefined. Used instead of "as"
// casts when reading data-dock-side / data-dock-align from the DOM — dataset
// entries are always string | undefined and may be stale or externally set.
function asDockSide(v: string | undefined): ClusterMember["dockSide"] {
  return v === "top" || v === "bottom" || v === "left" || v === "right" ? v : undefined;
}
function asDockAlign(v: string | undefined): ClusterMember["dockAlign"] {
  return v === "start" || v === "center" || v === "end" ? v : undefined;
}

// Find every realized `cb-window` frame in `group`. The group name is
// app-controlled (WindowProps.group), so it must NOT be interpolated into a CSS
// attribute selector: a value with a `"`, `\`, `]`, or other CSS-special char
// makes the selector invalid and querySelectorAll THROWS a SyntaxError — which,
// in closeCascade's `void close()` path, surfaces as an unhandled rejection that
// aborts the cluster teardown midway. Query the attribute-presence selector
// (always valid) and filter by exact value in JS instead.
function clusterFrames(group: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("cb-window[group]")).filter(
    (f) => f.getAttribute("group") === group,
  );
}

export function getClusterState(group: string): ClusterState {
  if (!group) return { lead: null, members: [] };
  const frames = clusterFrames(group);
  let lead: { name: string } | null = null;
  const members: ClusterMember[] = frames.map((f) => {
    const name = f.getAttribute("name") ?? "";
    if (f.hasAttribute("group-lead")) lead = { name };
    return {
      name,
      dockTo: f.dataset.dockTo,
      dockSide: asDockSide(f.dataset.dockSide),
      dockAlign: asDockAlign(f.dataset.dockAlign),
      rect: {
        x: parseFloat(f.style.left) || 0,
        y: parseFloat(f.style.top) || 0,
        width: f.offsetWidth || parseFloat(f.style.width) || 0,
        height: f.offsetHeight || parseFloat(f.style.height) || 0,
      },
      minimized: f.style.display === "none",
    };
  });
  return { lead, members };
}

// Close cascade (spec §cluster). Lead close → mark every member userClosed and
// return them so the Window widget can hide/unregister the whole subtree.
// Subordinate close → just that member (+ its dock-descendants stay rendered as
// orphans, matching v1). Returns the frames the caller should close, lead-last.
export function closeCascade(frame: HTMLElement): HTMLElement[] {
  const group = frame.getAttribute("group");
  if (!group) return [frame];
  if (!frame.hasAttribute("group-lead")) {
    // Subordinate: only this member closes; mark userClosed for persistence.
    frame.dataset.userClosed = "1";
    return [frame];
  }
  // Lead: the whole cluster closes.
  const members = clusterFrames(group);
  for (const m of members) m.dataset.userClosed = "1";
  // Lead last so subordinates unregister before the lead's reflow root vanishes.
  const subs = members.filter((m) => !m.hasAttribute("group-lead"));
  return [...subs, frame];
}
