import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { mountWidget } from "/js/lib/pc-ui-dom/renderer.ts";
import { makeEmotionInstance } from "/js/lib/pc-ui-dom/emotion-css.ts";

// The SW one-time-reload guard runs in index.html's inline loader (plain JS,
// because boot.ts itself can only be served once the SW controls the page and
// transpiles .ts). By the time this module evaluates, the SW is controlling.

// Launch an app: load it inside a SES Compartment, mount its widget tree into a
// fresh per-window shadow root with its own emotion instance. Returns the host
// element. App() runs INSIDE the render scope (mountWidget's withActiveCss) so
// the primitives' synchronous activeCss(style) calls resolve against this
// window's emotion instance.
async function launchApp(id: string): Promise<HTMLElement> {
  const { App } = await loadApp(id);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const css = makeEmotionInstance(root);
  // App() runs in the compartment and returns an inert spec; mountWidget's
  // realize() (host-realm) turns it into DOM. No DOM node crosses the membrane.
  mountWidget(() => App(), root, css);
  return host;
}

// Debug hook for the Phase 0 acceptance spec: SES rejects dynamic import()
// expressions in evaluated strings, so the Playwright spec can't re-import
// these modules post-lockdown — it reaches them through this host-realm hook.
(globalThis as { __pcBoot?: unknown }).__pcBoot = { launchApp };

async function main(): Promise<void> {
  // Phase 0 spike gate A — pinned options. overrideTaming:"severe" is the
  // load-bearing knob (Solid + emotion both assign over inherited frozen
  // data props); the others keep V8 stacks/console intact for debugging.
  lockdown({
    errorTaming: "unsafe",
    overrideTaming: "severe",
    stackFiltering: "verbose",
    consoleTaming: "unsafe",
    domainTaming: "unsafe",
  });

  await launchApp("hello");
}

main();
