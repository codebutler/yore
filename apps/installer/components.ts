// The Choose Components page's model: the component tree an app's packages
// make, what starts checked, what the user may change, and the space the
// checked ones need. Pure and headless (bun-tested in components.test.ts);
// view.ts only renders it. It knows packages, groups and the app itself —
// never which app.

import type { TreeCheck, TreeNode } from "../../sdk/gui/toolkit.ts";

/** One package the page offers (sdk/system/packages/internal/install.ts). */
export interface ComponentSpec {
  pkgId: string;
  /** The registry title. */
  title: string;
  optional?: boolean;
  /** "missing" | "current" | "stale". */
  state?: string;
  totalBytes?: number;
  /** The row's text (the title by default). */
  label?: string;
  /** The folder it sits in; none puts it at the top level. */
  group?: string;
  /** What the description box says about it. */
  description?: string;
  /** Asked for by name (a disc an app requested): starts checked. */
  selected?: boolean;
  /** Why it cannot be installed now ("Not published yet"); never checked. */
  unavailable?: string;
}

/** What the page shows. */
export interface ComponentsRequest {
  appTitle: string;
  /** Show the app itself first, greyed and checked: it is always installed. */
  includeApp?: boolean;
  components: readonly ComponentSpec[];
}

/** The app's own row. */
export const APP_ROW = "app";
const pkgRow = (pkgId: string) => `pkg:${pkgId}`;
const groupRow = (label: string) => `group:${label}`;

/** Format a byte count in human-friendly SI units (matches the decimal MB the
 *  components page shows). e.g. 4_700_000 → "4.7 MB", 512 → "512 B". */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${String(units[i])}`;
}

/** The user cannot change it: required, installed at the current version
 *  (removing lives in Add/Remove Programs), or not installable now. */
export function isLocked(c: ComponentSpec): boolean {
  return !c.optional || c.state === "current" || c.unavailable !== undefined;
}

/** The packages checked when the page opens: required, already installed
 *  (current or stale), and the one asked for. */
export function initialChecks(components: readonly ComponentSpec[]): Set<string> {
  const out = new Set<string>();
  for (const c of components) {
    if (c.unavailable !== undefined) continue;
    if (!c.optional || c.state === "current" || c.state === "stale" || c.selected) out.add(c.pkgId);
  }
  return out;
}

/** A row of the tree, before it is drawn: a package, a group, or the app. */
export type ComponentEntry =
  | { kind: "app"; id: string; label: string }
  | { kind: "package"; id: string; spec: ComponentSpec }
  | { kind: "group"; id: string; label: string; members: ComponentSpec[] };

/** The top level in manifest order: ungrouped packages where they are, each
 *  group where its first member is, holding every member in order. */
export function componentEntries(request: ComponentsRequest): ComponentEntry[] {
  const out: ComponentEntry[] = [];
  if (request.includeApp)
    out.push({ kind: "app", id: APP_ROW, label: `${request.appTitle} (required)` });
  const groups = new Map<string, ComponentSpec[]>();
  for (const c of request.components) {
    if (c.group === undefined) {
      out.push({ kind: "package", id: pkgRow(c.pkgId), spec: c });
      continue;
    }
    const members = groups.get(c.group);
    if (members) members.push(c);
    else {
      const list = [c];
      groups.set(c.group, list);
      out.push({ kind: "group", id: groupRow(c.group), label: c.group, members: list });
    }
  }
  return out;
}

/** A group's box: on when every member that can be installed is checked,
 *  off when none is. A member with nothing to install (unpublished) never
 *  counts, or the group could never read on. */
export function groupCheck(
  members: readonly ComponentSpec[],
  checks: ReadonlySet<string>,
): TreeCheck {
  const offered = members.filter((c) => c.unavailable === undefined);
  const on = offered.filter((c) => checks.has(c.pkgId)).length;
  return on === 0 ? "off" : on === offered.length ? "on" : "mixed";
}

function detailOf(c: ComponentSpec): string {
  if (c.unavailable !== undefined) return c.unavailable;
  if (c.state === "current") return "Installed";
  if (c.state === "stale") return "Update";
  return c.totalBytes ? fmtBytes(c.totalBytes) : "";
}

/** The tree's rows for the current checks. */
export function componentTree(request: ComponentsRequest, checks: ReadonlySet<string>): TreeNode[] {
  const leaf = (c: ComponentSpec): TreeNode => ({
    id: pkgRow(c.pkgId),
    label: c.label ?? c.title,
    check: checks.has(c.pkgId) ? "on" : "off",
    checkDisabled: isLocked(c),
    detail: detailOf(c),
    muted: c.unavailable !== undefined,
  });
  return componentEntries(request).map((e): TreeNode => {
    switch (e.kind) {
      case "app":
        return { id: e.id, label: e.label, check: "on", checkDisabled: true };
      case "package":
        return leaf(e.spec);
      case "group":
        return {
          id: e.id,
          label: e.label,
          check: groupCheck(e.members, checks),
          checkDisabled: e.members.every(isLocked),
          children: e.members.map(leaf),
        };
    }
  });
}

/** The groups, all open when the page opens. */
export function groupIds(request: ComponentsRequest): string[] {
  return componentEntries(request)
    .filter((e) => e.kind === "group")
    .map((e) => e.id);
}

/** The checks after the user asks to turn a row on or off. A group changes
 *  every member the user may change; a locked row does not change. */
export function toggleRow(
  request: ComponentsRequest,
  checks: ReadonlySet<string>,
  id: string,
  on: boolean,
): Set<string> {
  const next = new Set(checks);
  const set = (c: ComponentSpec) => {
    if (isLocked(c)) return;
    if (on) next.add(c.pkgId);
    else next.delete(c.pkgId);
  };
  for (const e of componentEntries(request)) {
    if (e.id === id && e.kind === "package") set(e.spec);
    if (e.kind !== "group") continue;
    if (e.id === id) e.members.forEach(set);
    else for (const c of e.members) if (pkgRow(c.pkgId) === id) set(c);
  }
  return next;
}

/** The bytes the checked packages download (installed ones need nothing). */
export function spaceRequired(
  components: readonly ComponentSpec[],
  checks: ReadonlySet<string>,
): number {
  let total = 0;
  for (const c of components) {
    if (!checks.has(c.pkgId) || c.state === "current" || c.unavailable !== undefined) continue;
    total += c.totalBytes ?? 0;
  }
  return total;
}

/** The checked package ids, in manifest order, for the installer. */
export function pickedPackages(
  components: readonly ComponentSpec[],
  checks: ReadonlySet<string>,
): string[] {
  return components
    .filter((c) => checks.has(c.pkgId) && c.unavailable === undefined)
    .map((c) => c.pkgId);
}

/** The row the page highlights first: the one asked for, else the first. */
export function firstRow(request: ComponentsRequest): string | null {
  const asked = request.components.find((c) => c.selected);
  if (asked) return pkgRow(asked.pkgId);
  return componentEntries(request)[0]?.id ?? null;
}

/** What the description box says about a row. */
export function describeRow(
  request: ComponentsRequest,
  checks: ReadonlySet<string>,
  id: string | null,
): { title: string; text: string } {
  for (const e of componentEntries(request)) {
    if (e.id === id && e.kind === "app")
      return {
        title: request.appTitle,
        text: `${request.appTitle} itself. It is always installed.`,
      };
    const specs = e.kind === "group" ? e.members : e.kind === "package" ? [e.spec] : [];
    if (e.id === id && e.kind === "group") {
      const on = e.members.filter((c) => checks.has(c.pkgId)).length;
      return {
        title: e.label,
        text: `${String(on)} of ${String(e.members.length)} selected.`,
      };
    }
    for (const c of specs) {
      if (pkgRow(c.pkgId) !== id) continue;
      const notes = c.description === undefined ? [] : [c.description];
      if (c.unavailable !== undefined) notes.push(`${c.unavailable}.`);
      else if (c.state === "current") notes.push("Installed.");
      else if (c.state === "stale") notes.push("An update is available.");
      else if (c.totalBytes) notes.push(`Downloads ${fmtBytes(c.totalBytes)}.`);
      return { title: c.label ?? c.title, text: notes.join(" ") };
    }
  }
  return { title: "Description", text: "Point at a component to see its description." };
}
