// The compatible bindings a connect drag offers (F16 § 8.5): a drop from a
// source — a control, or a tray chip — onto a target control lists every
// settable row of the target paired with every readable member of the
// source that fits it, most likely first. Pure: the view gathers the
// members' and rows' types from the language service and the registry and
// commits the pick through the store; nothing here reads a widget.

import type { Type } from "../../sdk/wren/language/types.ts";
import type { PropSpec } from "../../sdk/wren/runtime/controls/types.ts";
import { fitsRow } from "./language-provider.ts";

/** A readable member of the source: `name` as a formula spells it after
 *  the source's name ("" for the source itself — a chip's cell), and its
 *  certain type, or null. */
export interface ConnectMember {
  readonly name: string;
  readonly type: Type | null;
}

/** A settable row of the target: its key, its label, the Properties row's
 *  kind, whether a formula may be two-way (`link<Stem>` exists), and the
 *  type the row takes, or null when the row's shape says nothing certain. */
export interface ConnectRow {
  readonly key: string;
  readonly label: string;
  readonly kind: PropSpec["kind"];
  readonly linkable: boolean;
  readonly type: Type | null;
}

/** One row of the popup: the binding it would make. */
export interface ConnectCandidate {
  readonly key: string;
  /** The label it would make: `Checked ↔ item.done`, `Text ← todos.count`. */
  readonly label: string;
  readonly formula: string;
  readonly twoWay: boolean;
}

/** At most this many rows before Other formula…. */
export const CANDIDATE_CAP = 8;

/** The rows a drop most likely means (a control's content and state), ranked
 *  above the rest at an equal fit. */
const PRIMARY_KEYS: ReadonlySet<string> = new Set([
  "text",
  "checked",
  "value",
  "items",
  "selected",
  "enabled",
  "visible",
]);

/** The source's type when it is a cell: what it holds. */
function held(type: Type | null): Type | null {
  if (type?.kind === "class" && (type.name === "Signal" || type.name === "Computed"))
    return type.args?.[0] ?? null;
  return null;
}

function isCell(type: Type | null): boolean {
  return type?.kind === "class" && type.name === "Signal";
}

/** A list-shaped source: a List, a Store, a Query, or a cell of one. */
function isListLike(type: Type | null): boolean {
  if (!type) return false;
  const inner = held(type) ?? type;
  return (
    inner.kind === "class" &&
    (inner.name === "List" ||
      inner.name === "Store" ||
      inner.name === "Query" ||
      inner.name === "Sequence")
  );
}

function className(type: Type | null): string | null {
  if (!type) return null;
  if (type.kind === "class") return type.name;
  if (type.kind === "literal") return typeof type.value === "number" ? "Num" : "String";
  return null;
}

/** Whether `member`'s value fits `row` as a one-way formula, and how
 *  closely: 3 exact, 2 through a cell, 1 as text (`"%(…)"`), 0 not at all. */
function fit(member: ConnectMember, row: ConnectRow): { score: number; asText: boolean } {
  const type = member.type;
  if (row.kind === "formula") {
    // Items takes a list (or a Store, a Query, a cell of one); Selected a cell.
    if (row.key === "items") return { score: isListLike(type) ? 3 : 0, asText: false };
    return { score: isCell(type) ? 2 : 0, asText: false };
  }
  if (!row.type) return { score: 0, asText: false };
  if (!type) return { score: 0, asText: false };
  if (type.kind === "any") return { score: 0, asText: false };
  // A member that may be one of several things (a widget's `text`: a
  // String, a Run or a list of them) fits where any of them does — not as
  // closely as a certain one.
  if (type.kind === "union" && !type.of.every((t) => t.kind === "literal")) {
    let best = { score: 0, asText: false };
    for (const t of type.of) {
      const one = fit({ ...member, type: t }, row);
      if (one.score > best.score) best = one;
    }
    return { score: Math.min(best.score, 2), asText: best.asText };
  }
  // An enum row takes a literal (or a union of them), not any String.
  if (row.type.kind === "union") {
    const inner = held(type) ?? type;
    const literal =
      inner.kind === "literal" ||
      (inner.kind === "union" && inner.of.every((t) => t.kind === "literal"));
    if (!literal) return { score: 0, asText: false };
  }
  if (fitsRow(type, row.type)) return { score: held(type) ? 2 : 3, asText: false };
  if (
    row.type.kind === "class" &&
    row.type.name === "String" &&
    (row.kind === "text" || row.kind === "multiline")
  ) {
    const inner = held(type) ?? type;
    const name = className(inner);
    if (name === "Num" || name === "Bool" || name === "List" || name === "Sequence")
      return { score: 1, asText: true };
  }
  return { score: 0, asText: false };
}

/**
 * The bindings a drop of `source` onto a target with `rows` could make,
 * best first (§ 8.5): a member whose name is the row's first, then an exact
 * type, then a cell (two-way possible), then a text conversion. `twoWay` is
 * set on the row that ranks first when a cell lands on an input row and the
 * row is linkable (decision 11). At most `CANDIDATE_CAP` rows.
 */
export function connectCandidates(
  source: string,
  members: readonly ConnectMember[],
  rows: readonly ConnectRow[],
  options: { readonly targetIsInput?: boolean } = {},
): ConnectCandidate[] {
  const scored: { candidate: ConnectCandidate; rank: number; order: number }[] = [];
  let order = 0;
  for (const row of rows) {
    if (row.key === "name" || row.kind === "readonly") continue;
    for (const member of members) {
      const { score, asText } = fit(member, row);
      if (!score) continue;
      const path = member.name ? `${source}.${member.name}` : source;
      const formula = asText ? `"%(${path})"` : path;
      const cell = isCell(member.type);
      const twoWay = cell && row.linkable && options.targetIsInput === true;
      const sameName =
        member.name !== "" && member.name.toLowerCase() === row.key.toLowerCase() ? 1 : 0;
      // Same name first, then by fit; a cell on an input ranks ↔ first.
      // A member named like the row is the row's, whatever its fit; the
      // rest rank by fit, then two-way, then the content rows, Items first.
      const rank = sameName
        ? 1000 + (PRIMARY_KEYS.has(row.key) ? 3 : 0)
        : score * 10 +
          (twoWay ? 5 : 0) +
          (PRIMARY_KEYS.has(row.key) ? 3 : 0) +
          (row.key === "items" ? 1 : 0);
      scored.push({
        candidate: {
          key: row.key,
          label: `${row.label} ${twoWay ? "↔" : "←"} ${formula}`,
          formula,
          twoWay,
        },
        rank,
        order: order++,
      });
    }
  }
  scored.sort((a, b) => b.rank - a.rank || a.order - b.order);
  const out: ConnectCandidate[] = [];
  const seen = new Set<string>();
  for (const { candidate } of scored) {
    const id = `${candidate.key}|${candidate.formula}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(candidate);
    if (out.length >= CANDIDATE_CAP) break;
  }
  return out;
}
