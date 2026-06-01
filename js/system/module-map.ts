import * as pcui from "/js/lib/pc-ui/index.ts";
import * as jsxRuntime from "/js/lib/pc-ui/jsx-runtime.ts";
import * as pcosMenu from "/js/lib/pc-os/menu.ts";

// The require-resolution map the app Compartment sees. Specifier → a host
// module namespace. Host-instantiated: the compartment shares the host's ONE
// pc-ui (and jsx-runtime) instance, so Solid + emotion stay host-realm and all
// reactivity is created host-side (Phase 0 spike gate B). The compartment's
// CJS code calls `require(spec)` (supplied by sandbox-host) which reads this.
//
// The jsx-runtime entry is needed because sucrase's automatic JSX runtime
// rewrites `<Box/>` to `require("/js/lib/pc-ui/jsx-runtime").jsx(...)`.
//
// pc-os/* are imperative service facades (NOT widgets) — thin curated wrappers
// over host-side engines (menu-host, window-manager, …). Added as built.
export function buildModuleMap(): Record<string, object> {
  return {
    "pc-ui": pcui,
    "/js/lib/pc-ui/jsx-runtime": jsxRuntime,
    "pc-os/menu": pcosMenu,
    // No-op pc-os/lifecycle entry (full module is a later phase).
    "pc-os/lifecycle": {
      onBeforeQuit: (_h: () => void) => {},
      onPageHide: (_h: () => void) => {},
      quit: () => {},
    },
  };
}
