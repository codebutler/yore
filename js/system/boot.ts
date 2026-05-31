import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { mountWidget } from "/js/lib/pc-ui-dom/renderer.ts";
import { makeEmotionInstance } from "/js/lib/pc-ui-dom/emotion-css.ts";

// The SW one-time-reload guard runs in index.html's inline loader (plain JS,
// because boot.ts itself can only be served once the SW controls the page and
// transpiles .ts). By the time this module evaluates, the SW is controlling.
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

  const { App } = await loadApp("hello");

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const css = makeEmotionInstance(root);
  // App() runs INSIDE the render scope (via mountWidget's withActiveCss) so the
  // primitives' synchronous activeCss(style) calls resolve against this
  // window's emotion instance.
  mountWidget(() => App() as Node, root, css);
}

main();
