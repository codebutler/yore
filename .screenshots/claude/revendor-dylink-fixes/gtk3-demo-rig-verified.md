# gtk3-demo running under the fixed engine (browser rig)

**Shows:** gtk3-demo rendering its full UI (sidebar, tabs, widgets) through sommelier/greenfield in a headless-Chromium guest boot — previously it exited 132 with `RuntimeError: function signature mismatch` the moment pango's harfbuzz shim called a dlsym'd pointer. Verified on the local browser rig (nix-wasm demo/web + real COOP/COEP + the preview's guest artifacts) running the exact engine bytes this PR vendors.
**Area:** vendor/linux-wasm/runtime/ (dylink.js, ffi-codegen.js — nix-wasm#137 + #139)
**Used in:** PR #(see branch) · commit d2e69e85
**Captured:** 2026-07-11

![gtk3-demo running in the browser guest](./gtk3-demo-rig-verified.png)
