// Frozen #950 public-API debt ledger.
//
// This file deliberately contains names and import facts, not numeric
// ceilings.  A finding is allowed only while its exact identity remains in
// one of these sets.  Removing a finding therefore needs no ledger churn;
// introducing a new name, signature category, or direct implementation import
// fails the gate immediately.

/** Logic-heavy class implementations that still live in the public index. */
export const ALLOWED_LEGACY_TOOLKIT_CLASS_DECLARATIONS = new Set();

/** Legacy class bindings still imported from the canonical toolkit index. */
export const ALLOWED_LEGACY_TOOLKIT_IMPORTS = new Set();

/** Current widget implementation names still exposed by toolkit.ts. */
export const ALLOWED_R_EXPORTS = new Set(["RBox", "RSplitView", "RWidget", "RWindow"]);

/** Current prefixed color/layout helper exports. */
export const ALLOWED_R_HELPER_EXPORTS = new Set();

/** Current exported functions whose names still expose implementation terminology. */
export const ALLOWED_RETAINED_EXPORTS = new Set();

/**
 * Public signature findings are keyed as export|location|category|name.
 * `location` identifies a public member/parameter rather than a source line,
 * so unrelated edits do not churn the ledger.
 */
export const ALLOWED_PUBLIC_SIGNATURE_FINDINGS = new Set([
  "setTooltipProvider|parameter0|dom|HTMLElement",
  "Widget|__deprecated_el/type|dom|HTMLElement",
  "Widget|attachPlatform/parameter0|dom|HTMLElement",
  "Widget|clickInfo/parameter0|dom|Event",
  "Widget|node/type|dom|HTMLElement",
]);

/**
 * Direct application imports of implementation files. The key is
 * source-file|module-specifier and values are imported=local bindings. This
 * catches a new binding in an already-known module as well as a new path.
 */
export const ALLOWED_APP_IMPLEMENTATION_IMPORTS = new Map([]);
