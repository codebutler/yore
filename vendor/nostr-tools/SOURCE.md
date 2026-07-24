# Vendored nostr-tools — provenance

Vendored by `vendor/build.sh` on 2026-07-24T17:57:52.055Z.

**Do not hand-edit `nostr-tools.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `nostr-tools` | 2.17.2 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `nostr-tools.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
