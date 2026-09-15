import type { LayoutState, RenderSnapshot } from "./types.ts";

const AUTO_FILL_FIELDS = ["autoColumnsMin", "autoFillColumnWidth"] as const;

function validateAutoFillValue(
  field: (typeof AUTO_FILL_FIELDS)[number],
  value: number | undefined,
) {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0))
    throw new Error(`${field} must be finite and greater than zero`);
}

/** Closed semantic admission for Grid auto-fill numeric widths. */
export function validateGridAutoFillLayout(changes: Partial<LayoutState>): void {
  for (const field of AUTO_FILL_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(changes, field)) continue;
    validateAutoFillValue(field, changes[field]);
  }
}

/** Defensive admission for renderer inputs, including inherited field values. */
export function validateGridAutoFillLayoutInput(changes: Partial<LayoutState>): void {
  for (const field of AUTO_FILL_FIELDS) validateAutoFillValue(field, changes[field]);
}

/** Defensive renderer admission for an authored snapshot subtree. */
export function validateGridAutoFillSnapshot(snapshot: RenderSnapshot): void {
  validateGridAutoFillLayoutInput(snapshot.state.layout);
  for (const child of snapshot.children) validateGridAutoFillSnapshot(child);
}
