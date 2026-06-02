// Tabs / Tab — the tab-strip primitive (spec §UI custom-elements cb-tabs;
// Navigation/selection group). Absorbs v1's <cb-tabs> / <cb-tab> pair +
// css/cb-tabs.css into a Box-based family of pure data builders.
//
//   Tabs({ value: "inbox", onChange },
//     Tab({ value: "inbox" }, "Inbox"),
//     Tab({ value: "sent" }, "Sent"),
//     Tab({ value: "drafts", disabled: true }, "Drafts"),
//   )
//
// Active tab = whichever Tab's `value` matches the strip's `value` prop (the
// strip owns selection — same single-source model v1's `.value` getter/setter
// exposed). Clicking an enabled Tab calls onChange(value); the caller flips its
// own state and re-renders (no internal mutation — matches the v2 reactive model
// where selection lives in app state, not the DOM).
//
// Variants:
//   subtle — smaller, less chrome, for nested sub-tab strips inside a panel
//            (v1's <cb-tabs variant="subtle">).
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/tag classes):
//   - Tabs root → [data-tabs] + tabsRecipe (the variant matrix; ALSO carries the
//     descendant tab/active/hover/focus/disabled rules, mirroring v1's
//     ::slotted cascade, so a Tab needs no inline state style).
//   - Tab       → [data-tab]; ACTIVE is [data-selected] (NOT v1's [active] attr /
//     .is-selected class — the v2 selection-state-as-data-attr rule); disabled is
//     [aria-disabled] (the recipe's `& [data-tab][aria-disabled]` rule keys off
//     it), and onClick is suppressed at build time so a disabled Tab is inert.
//
// Token-only colors (rgb(var(--c-*) / α)); cursor via var(--cursor-pointer).
// Pure data builders, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { tabsRecipe } from "../recipes/tabs.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// ── Marker attribute the strip's wire() pass reads off each child Tab spec. The
// recipe's descendant selectors key off it, so it must stay in sync with
// recipes/tabs.ts. ──────────────────────────────────────────────────────────
const TAB_ATTR = "data-tab";

export type TabsVariant = "default" | "subtle";

export interface TabsProps {
  // The active tab's value (the strip owns selection — single source of truth).
  value?: string | null;
  variant?: TabsVariant;
  onChange?: (value: string) => void;
  style?: StyleObject;
  children?: WidgetTree;
}

export interface TabProps {
  value: string;
  disabled?: boolean;
  style?: StyleObject;
  children?: WidgetTree;
}

// Tab() is a standalone pure builder with no coupling to the strip: a Tab built
// OUTSIDE a Tabs() still renders in its resting state, it just gets no selection
// or onChange wiring. The strip owns selection — Tabs()'s wire() pass reads the
// [data-tab]/[data-value] markers off each slotted child spec, returns a NEW
// spec for the active one ([data-selected] added) and for each enabled one
// (onClick → onChange wired), and leaves the inert children the caller built
// untouched. This mirrors the v1 model where <cb-tabs>.value drove the active
// child.

export function Tab(props: TabProps): ElementSpec {
  const disabled = props.disabled === true;
  const style: StyleObject = { ...props.style };
  // [data-tab] (the strip's wire() marker) + [data-value] + the disabled state
  // [aria-disabled] are set directly on the Box JSX; aria-disabled is omitted on
  // an enabled tab.
  return (
    <Box
      role="tab"
      tabIndex={disabled ? -1 : 0}
      style={style}
      data-tab=""
      data-value={String(props.value)}
      aria-disabled={disabled ? "true" : undefined}
    >
      {props.children}
    </Box>
  );
}

export function Tabs(props: TabsProps = {}): ElementSpec {
  const style: StyleObject = {
    ...tabsRecipe({ variant: props.variant ?? "default" }),
    ...props.style,
  };

  const active = props.value ?? null;
  const onChange = props.onChange;

  // Resolve the slotted Tab specs: the active one gets [data-selected] and each
  // enabled tab's click wires to onChange(value). This keeps Tab() a pure
  // standalone builder while the strip owns selection (v1's <cb-tabs>.value). A
  // matched Tab is RETURNED AS A NEW SPEC (attrs + on merged), never mutated in
  // place — the inert child the caller built is left untouched. Events live on
  // spec.on (keyed by the projected event name), the channel buildSpec collects
  // onClick into.
  const wire = (node: WidgetTree): WidgetTree => {
    if (Array.isArray(node)) return node.map(wire);
    if (node == null || typeof node !== "object" || !("_pcui" in node)) return node;
    const spec: ElementSpec = node;
    const attrs = spec.attrs;
    if (!attrs || !(TAB_ATTR in attrs)) return node;
    const value = String(attrs["data-value"]);
    const disabled = attrs["aria-disabled"] != null;
    const selected = active != null && value === active;
    if (!selected && (disabled || !onChange)) return node;
    return {
      ...spec,
      attrs: selected ? { ...attrs, "data-selected": "" } : attrs,
      on: !disabled && onChange ? { ...spec.on, click: () => onChange(value) } : spec.on,
    };
  };

  const children = wire(props.children);

  // [data-tabs] is the query/selection hook the recipe's descendant rules reach
  // through, set directly on the root Box JSX.
  return (
    <Box role="tablist" style={style} data-tabs="">
      {children}
    </Box>
  );
}
