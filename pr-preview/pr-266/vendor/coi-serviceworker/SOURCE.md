# Vendored coi-serviceworker — provenance

coi-serviceworker 0.1.7 (Guido Zuidhof, MIT) — registers a service worker that
re-serves responses with `COOP: same-origin` + `COEP: require-corp`, making the
page **cross-origin isolated** (→ `SharedArrayBuffer`) on hosts that can't set
those headers themselves. We need it for GitHub Pages so the Terminal's WASI
worker+SAB futex bridge works in production (issue #72 / `docs/terminal.md`
§20). It's a no-op when the headers are already present (e.g. `dev-server.py`).

- **The runtime file lives at the repo ROOT** (`/coi-serviceworker.js`), not
  here — a service worker's scope is its own directory, so it must sit at the
  site root to cover the whole app (Pages can't send `Service-Worker-Allowed`).
  `index.html` loads it as the very first `<script>`.
- `LICENSE` — MIT.

Refresh: re-download `coi-serviceworker.min.js` from the pinned
`unpkg.com/coi-serviceworker@0.1.7` and place it at the repo root.
