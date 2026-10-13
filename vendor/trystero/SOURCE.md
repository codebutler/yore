# Vendored @trystero-p2p/nostr, @trystero-p2p/core, @noble/secp256k1 — provenance

Vendored by `vendor/build.sh` on 2026-10-12T01:25:48.042Z.

**Do not hand-edit `trystero.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@trystero-p2p/nostr` | 0.26.0 |
| `@trystero-p2p/core` | 0.26.0 |
| `@noble/secp256k1` | 3.1.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `trystero.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
