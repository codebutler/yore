// AppRoot — the optional app-level wrapper (Phase 1, Task 8 Step 7).
//
// `AppRoot({ id, theme }, ...children)` does two jobs (spec §AppRoot):
//   1. Applies `theme` CSS-custom-property overrides to the app's window roots.
//      The Window chrome reads every tunable from a `var(--cb-*, <token>)`
//      fallback (see window.ts frameStyle/titlebarStyle), and CSS custom
//      properties INHERIT down the DOM tree — so an AppRoot wrapper element
//      carrying the override declarations in its `style` cascades them into
//      every descendant Window's chrome WITHOUT global CSS injection or
//      per-app `cb-window[app=...]` selectors (the v1 anti-pattern this
//      replaces). Stickies recolors its note-paper titlebar this way.
//   2. Carries the app-level context (`id`, `theme`) as inert data on the spec,
//      readable host-side (see appContextFromSpec) so the system knows which
//      registry id owns this subtree.
//
// AppRoot is INERT like every other widget: it returns an ElementSpec (a Box
// wrapper), never a DOM node. The host renderer realizes it; the wrapper's
// style:{} (theme vars) resolves through the active window's emotion css the
// same as any widget style.
//
// AppRoot is OPTIONAL. An app whose `App()` returns a `Window` (or `For` over
// windows / a `Canvas` wallpaper) directly is wrapped by the system in an
// implicit `AppRoot({ id: <manifestId> })` (see implicitlyWrap below) so the
// app context is always present; apps author an explicit AppRoot only to pass
// `theme`.
import { Box } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

// A theme override is a flat map of `--cb-*` chrome custom properties → values
// (spec §AppRoot "Defined chrome custom properties"). Values are plain CSS
// strings (colors via tokens, never raw hex per CLAUDE.md).
export type ThemeOverride = Record<string, string>;

export interface AppRootProps {
  id: string;
  theme?: ThemeOverride;
  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

// Marker datasets the renderer/implicit-wrap key off. `data-app-root` tags the
// wrapper; `data-app-id` is the owning registry id.
const APP_ROOT_ATTR = "data-app-root";
const APP_ID_ATTR = "data-app-id";

export function AppRoot(props: AppRootProps): ElementSpec {
  // The theme vars become custom-property declarations in the wrapper's style.
  // They are valid style keys ("--cb-titlebar-bg": "rgb(...)") that emotion
  // emits verbatim and that inherit into descendant Window chrome.
  const style: StyleObject = { ...props.theme, ...props.style };
  // Authored as a <Box> wrapper. The marker datasets (data-app-root/-app-id) are
  // NOT Box props, so they can't ride the JSX element — they're stamped onto the
  // emitted spec afterward, exactly as before, keeping the spec output identical.
  // `display: contents` would drop the box from layout, but Windows are
  // position:absolute so the wrapper needs no geometry of its own; it stays a
  // zero-impact block that simply scopes the inherited vars.
  const spec = (
    <Box class={props.class} style={style}>
      {props.children}
    </Box>
  );
  spec.attrs = {
    ...spec.attrs,
    [APP_ROOT_ATTR]: "",
    [APP_ID_ATTR]: props.id,
  };
  return spec;
}

// Is this spec an AppRoot (already wrapped)? Used by the system's implicit-wrap
// so an app that returns an explicit AppRoot isn't double-wrapped.
export function isAppRoot(spec: unknown): spec is ElementSpec {
  if (typeof spec !== "object" || spec === null) return false;
  // Read each field through the narrowest honest structural type: `in` confirms
  // the property exists before widening the access to `{ prop: unknown }`.
  // These casts are to { single-property: unknown } — the minimum shape needed
  // to read one field off a confirmed-object value without asserting the whole
  // ElementSpec structure prematurely.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  if (!("_pcui" in spec) || (spec as { _pcui: unknown })._pcui !== "el") return false;
  if (!("attrs" in spec)) return false;
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const attrs = (spec as { attrs: unknown }).attrs;
  return typeof attrs === "object" && attrs !== null && APP_ROOT_ATTR in attrs;
}

// Wrap a bare App() return in an implicit AppRoot({ id }) unless it already IS
// one (spec §AppRoot "the system wraps the return in an implicit AppRoot"). The
// system calls this on every app launch so app context is always present.
export function implicitlyWrap(appReturn: WidgetTree, manifestId: string): ElementSpec {
  if (isAppRoot(appReturn)) return appReturn;
  return AppRoot({ id: manifestId, children: appReturn });
}

// Read the app context (id + theme override keys) back off a realized-or-inert
// AppRoot spec. Host-side helper; returns null for a non-AppRoot spec.
export function appContextFromSpec(spec: unknown): { id: string } | null {
  if (!isAppRoot(spec)) return null;
  // isAppRoot narrows spec to ElementSpec; attrs is Record<string,unknown>|undefined
  // but isAppRoot already verified typeof attrs === "object" && attrs !== null,
  // so the fallback {} is unreachable in practice — it satisfies the type without
  // a cast or non-null assertion.
  const attrs: Record<string, unknown> = spec.attrs ?? {};
  return { id: String(attrs[APP_ID_ATTR] ?? "") };
}
