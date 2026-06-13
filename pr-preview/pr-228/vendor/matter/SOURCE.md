# Vendored matter-js — provenance

matter-js 0.20.0 (@liabru, MIT) — the 2D physics engine, used by the
tamagotchi/pinball-style wallpapers. A UMD build exposing the global `Matter`;
`index.html` loads it with a plain `<script src>`.

- `matter.min.js` — the upstream UMD build, copied verbatim from
  `https://unpkg.com/matter-js@0.20.0/build/matter.min.js`.
- `LICENSE` — MIT.

Vendored (issue #72) so pc is self-contained + offline and COEP-safe (a
cross-origin `<script>` is blocked under `Cross-Origin-Embedder-Policy:
require-corp`). Refresh: re-download from the pinned unpkg URL.
