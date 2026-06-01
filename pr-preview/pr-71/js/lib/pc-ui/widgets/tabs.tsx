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

// ── Marker attributes — the recipe's descendant selectors key off these, so
// they must stay in sync with recipes/tabs.ts. ──────────────────────────────
const ROOT_ATTR = "data-tabs";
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

// Internal: the strip passes its active value + onChange down to each Tab via a
// module-scoped context object set during the Tabs() call. Pure builders run
// synchronously top-down, so this is safe (no async between Tabs() and its Tab()
// children being constructed by the caller). Tabs() reads it back off the specs
// it was handed — see resolveTabs below — so a Tab built OUTSIDE a Tabs() still
// renders (resting state), it just won't wire selection/onChange.
//
// We don't use a context global: instead Tabs() post-processes its children's
// specs, stamping [data-selected] on the matching Tab and wiring its onClick.
// That keeps Tab() a standalone pure builder (no hidden coupling) while letting
// the strip own selection — the v1 model where <cb-tabs>.value drove the active
// child.

export function Tab(props: TabProps): ElementSpec {
  const disabled = props.disabled === true;
  const style: StyleObject = { ...(props.style ?? {}) };
  // The Box(...) call is now authored as a <Box> JSX element — the jsx runtime
  // calls Box({ role, tabIndex, style, children }) with these same props, so the
  // emitted spec is identical to the prior direct call.
  const spec = (
    <Box role="tab" tabIndex={disabled ? -1 : 0} style={style}>
      {props.children}
    </Box>
  ) as ElementSpec;
  const attrs: Record<string, unknown> = {
    ...(spec.attrs ?? {}),
    [TAB_ATTR]: "",
    "data-value": String(props.value),
  };
  if (disabled) attrs["aria-disabled"] = "true";
  spec.attrs = attrs;
  return spec;
}

export function Tabs(props: TabsProps = {}): ElementSpec {
  const style: StyleObject = {
    ...tabsRecipe({ variant: props.variant ?? "default" }),
    ...(props.style ?? {}),
  };

  const active = props.value ?? null;
  const onChange = props.onChange;

  // Post-process the slotted Tab specs: mark the active one [data-selected] and
  // wire each enabled tab's click → onChange(value). This keeps Tab() a pure
  // standalone builder while the strip owns selection (v1's <cb-tabs>.value).
  // Events live on spec.on (keyed by the projected event name) — set on.click
  // directly, the same channel buildSpec collects onClick into.
  const wire = (node: WidgetTree): WidgetTree => {
    if (Array.isArray(node)) {
      node.forEach(wire);
      return node;
    }
    if (node == null || typeof node !== "object" || !("_pcui" in node)) return node;
    const spec = node as ElementSpec;
    const attrs = spec.attrs;
    if (attrs && TAB_ATTR in attrs) {
      const value = String(attrs["data-value"]);
      const disabled = attrs["aria-disabled"] != null;
      if (active != null && value === active) {
        spec.attrs = { ...attrs, "data-selected": "" };
      }
      if (!disabled && onChange) {
        spec.on = { ...(spec.on ?? {}), click: () => onChange(value) };
      }
    }
    return node;
  };

  const children = wire(props.children as WidgetTree);

  // The Box(...) call is now authored as a <Box> JSX element — same role/style/
  // children props → same emitted spec; the [data-tabs] stamp below is unchanged.
  const spec = (
    <Box role="tablist" style={style}>
      {children}
    </Box>
  ) as ElementSpec;
  // [data-tabs] is the query/selection hook the recipe's descendant rules reach
  // through; Box's spec builder only carries BOX_ATTRS, so stamp it here.
  spec.attrs = { ...(spec.attrs ?? {}), [ROOT_ATTR]: "" };
  return spec;
}
