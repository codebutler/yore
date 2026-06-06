import * as pcui from "/js/ui/index.ts";
import * as jsxRuntime from "/js/ui/jsx-runtime.ts";
// Solid reactivity is listed as an explicit dependency so compartment code can
// import it directly from the vendor path instead of going through the pc-ui
// barrel. One host instance is shared across all realms.
import * as solid from "solid";
// Temporal — the frozen vendored polyfill with a 2003-pinned `Now`. The SAME
// tamed namespace the compartment-loader endows as a global, so `import
// { Temporal } from "temporal"` and the ambient `Temporal` agree on the pin.
import { Temporal as temporalNs, toTemporalInstant } from "./tamed-temporal.ts";
import * as pcosMenu from "/js/runtime/capabilities/menu.ts";
import * as pcosVfs from "/js/runtime/capabilities/vfs.ts";
import * as pcosDialog from "/js/runtime/capabilities/dialog.ts";
import * as pcosTime from "/js/runtime/capabilities/time.ts";
import * as pcosTheme from "/js/runtime/capabilities/theme.ts";
import * as pcosClipboard from "/js/runtime/capabilities/clipboard.ts";
import * as pcosIcons from "/js/runtime/capabilities/icons.ts";
import * as pcosFiles from "/js/runtime/capabilities/files.ts";
import * as pcosOpen from "/js/runtime/capabilities/open.ts";
import * as pcosMarkdown from "/js/runtime/capabilities/markdown.ts";
import * as pcosDocuments from "/js/runtime/capabilities/documents.ts";
import { createStorage } from "/js/runtime/capabilities/storage.ts";
import { createLifecycle } from "/js/runtime/capabilities/lifecycle.ts";
import { createAppTray } from "/js/runtime/capabilities/tray.ts";
import * as pcosKeyboard from "/js/runtime/capabilities/keyboard.ts";
import * as pcosApps from "/js/runtime/capabilities/apps.ts";
import * as pcosSession from "/js/runtime/capabilities/session.ts";
import * as pcosPointer from "/js/runtime/capabilities/pointer.ts";
import * as pcosVisual from "/js/runtime/capabilities/visual.ts";
import * as pcosOverlay from "/js/runtime/capabilities/overlay.ts";
import * as pcosViewport from "/js/runtime/capabilities/viewport.ts";
import * as pcosTray from "/js/runtime/capabilities/tray.ts";
import * as pcosAssets from "/js/runtime/capabilities/assets.ts";
import * as pcosAudio from "/js/runtime/capabilities/audio.ts";
import * as pcosIdentity from "/js/runtime/capabilities/identity.ts";
import * as pcosBus from "/js/runtime/capabilities/bus.ts";
import { createNetwork } from "/js/runtime/capabilities/network.ts";

// The require-resolution map the app Compartment sees. Specifier → a host
// module namespace. Host-instantiated: the compartment shares the host's ONE
// pc-ui (and jsx-runtime) instance, so Solid + emotion stay host-realm and all
// reactivity is created host-side. The compartment's
// CJS code calls `require(spec)` (supplied by sandbox-host) which reads this.
//
// The jsx-runtime entry is needed because sucrase's automatic JSX runtime
// rewrites `<Box/>` to `require("/js/ui/jsx-runtime").jsx(...)`.
//
// pc-os/* are imperative service facades (NOT widgets) — thin curated wrappers
// over host-side engines (menu-host, window-manager, …) + carried v1 services
// (vfs). Added as built. NOTE: some facades (pc-os/vfs) wrap browser-only v1
// code (window/IDB at load), so this module — and anything importing it — is
// NOT headless-importable; the map's correctness is verified in the browser
// (the per-app e2es), and headless tests import individual headless-safe facades
// directly (see js/lib/pc-os/menu.test.ts / storage.test.ts).
//
// Takes the calling app's id so per-app NAMESPACED facades (pc-os/storage) bind
// the namespace at load — not forgeable by app code.
export function buildModuleMap(appId: string): Record<string, object> {
  return {
    "pc-ui": pcui,
    "/js/ui/jsx-runtime": jsxRuntime,
    // Solid reactivity — the one host Solid instance, shared across realms.
    // Compartment code imports it as the bare "solid" specifier (never through
    // the pc-ui barrel); host modules resolve the same specifier via the import map.
    "solid": solid,
    // Temporal — bound to the tamed namespace (2003-pinned Now), matching the
    // ambient global the compartment-loader endows so both seams agree.
    "temporal": { Temporal: temporalNs, toTemporalInstant },
    "pc-os/menu": pcosMenu,
    "pc-os/vfs": pcosVfs,
    "pc-os/dialog": pcosDialog,
    "pc-os/time": pcosTime,
    "pc-os/theme": pcosTheme,
    "pc-os/clipboard": pcosClipboard,
    "pc-os/icons": pcosIcons,
    "pc-os/files": pcosFiles,
    "pc-os/open": pcosOpen,
    "pc-os/markdown": pcosMarkdown,
    "pc-os/documents": pcosDocuments,
    "pc-os/keyboard": pcosKeyboard,
    // Allowlisted bundled-asset loader (loadText/loadBytes over a fixed exact-match
    // allowlist — no free path, no traversal; the controlled alternative to a
    // compartment forging a host fetch, cf. escape-e2e #15/#16).
    "pc-os/assets": pcosAssets,
    // Host-side WebAudio synth driven by inert VoiceSpec descriptors (no
    // AudioContext/AudioNode crosses; now()→number, play(spec,when)→void).
    "pc-os/audio": pcosAudio,
    // The user's cryptographic identity as an inert facade — hex public keys +
    // screen name/profile/prefs + sign/verify/deriveBits over Uint8Array. The
    // Ed25519/X25519 private CryptoKeys stay host-side, never crossing (#18).
    "pc-os/identity": pcosIdentity,
    // In-process pub/sub + properties (on/emit/property). GLOBAL (v1 parity) for
    // cross-window state sync; every payload is structured-cloned to inert data
    // host-side so no live cross-realm reference crosses between compartments.
    "pc-os/bus": pcosBus,
    // Per-app P2P over Trystero: ensureOnline + joinRoom → an INERT room facade
    // (peer ids are strings, never the RTCPeerConnections; send/recv carry inert
    // data). The calling app's id is the Trystero appId (v1 per-app namespacing).
    "pc-os/network": createNetwork(appId),
    "pc-os/storage": createStorage(appId),
    // Per-app lifecycle: quit() closes THIS app's own windows (v1 requestQuit);
    // onBeforeQuit/onPageHide are still no-ops (full lifecycle is a later phase).
    "pc-os/lifecycle": createLifecycle(appId),
    // Per-app tray: every icon id is namespaced `${appId}:${id}` at the boundary,
    // so an app manages only its OWN tray icons — it can't touch chrome's volume/
    // network entries, enumerate other apps' icons, or rebind the host (#33). The
    // elevated chrome map overrides this with the raw registry.
    "pc-os/tray": createAppTray(appId),
  };
}

// ── Elevated capability set (chrome compartments only) ────────────────────────
//
// Chrome units (taskbar, desktop-shell, Start menu, clock, show-desktop, …) run
// in privileged SES compartments and need capabilities that regular apps must
// NOT have. The privilege boundary is exactly THIS map delta: a chrome id gets
// `{ ...buildModuleMap(id), ...elevatedCaps }` while a regular app only gets the
// base map above.
//
// INERT CONTRACT: every value in elevatedCaps hands back plain data / void —
// never a host object, HTMLElement, or live DOM reference. The SES compartment
// enforces that document/window are genuinely absent; the capability surface
// is the ONLY seam, so it must be audited once and held tight here.
//
// Current elevated caps (minimal — extended per migration blueprint §2):
//   pc-os/apps    — launch / toggleVisibility / appsByKind / quit
//   pc-os/session — isHidden / onVisibilityChange
//
// The renderer interface, float controller, window controller, tray controller,
// reactive-list engine, and drag/keyboard projections will join this set in the
// numbered build order of the blueprint. They are NOT included here yet; their
// host impls don't exist. Adding them is additive (extend elevatedCaps + wire in
// boot) and never touches the regular buildModuleMap.
const elevatedCaps: Record<string, object> = {
  "pc-os/apps": pcosApps,
  "pc-os/session": pcosSession,
  // Chrome-tier gesture engines (desktop icon drag + marquee selection).
  // Regular apps use the Box onPointer* SynthEvent path; these host loops are
  // for the desktop chrome compartment which needs window-level listener access.
  "pc-os/pointer": pcosPointer,
  // Chrome-tier full-window visual canvas (wallpaper / saver from chrome compartment).
  "pc-os/visual": pcosVisual,
  // Chrome-tier body-level toast notifications.
  "pc-os/overlay": pcosOverlay,
  // Chrome-tier viewport size + resize events (host-side read of innerWidth/innerHeight).
  "pc-os/viewport": pcosViewport,
  // Chrome-tier tray-icon registry (taskbar subscribes; boot + apps push icons).
  "pc-os/tray": pcosTray,
};

/**
 * Module map for a privileged chrome compartment.
 *
 * Equals the base app map PLUS the elevated capabilities. The `chromeId` is
 * used the same way `appId` is in buildModuleMap: it namespaces pc-os/storage
 * (each chrome unit gets its own isolated storage namespace).
 *
 * Only loadChrome() (js/system/load-chrome.ts) calls this. Nothing on
 * __pcBoot exposes this function or the elevated caps it carries.
 */
export function buildChromeModuleMap(chromeId: string): Record<string, object> {
  return { ...buildModuleMap(chromeId), ...elevatedCaps };
}
