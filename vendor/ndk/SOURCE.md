# Vendored @nostr-dev-kit/ndk, @nostr-dev-kit/cache-dexie, @nostr-dev-kit/messages — provenance

Vendored by `vendor/build.sh` on 2026-07-24T17:41:18.997Z.

**Do not hand-edit `ndk.mjs` — re-run `vendor/build.sh`.**

| Package | Version (from vendor/package.json) |
|---|---|
| `@nostr-dev-kit/ndk` | 3.0.3 |
| `@nostr-dev-kit/cache-dexie` | 2.7.8 |
| `@nostr-dev-kit/messages` | 2.0.0 |

Layout:
- `entry.mjs`  — re-export surface (the API our app code uses).
- `ndk.mjs` — bundled output, self-contained (no bare imports).
- `LICENSE`     — concatenated licenses from each upstream package.
- `build.json`  — package list + required export symbols (for
                  the build-time verifier).

Reproduce:
```
vendor/build.sh
```
