# Vendored Trystero — provenance

Vendored by `vendor/trystero/build.sh` on 2026-05-17T19:10:57Z.

**Do not hand-edit files in this directory — re-run `build.sh` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

Trystero is a WebRTC peer-to-peer matchmaking library. We vendor two
signaling strategies — `torrent` (BitTorrent WebSocket trackers) and
`nostr` (Nostr relays) — plus shared `core` and nostr's `@noble/
secp256k1` runtime dep. Only one strategy is imported at runtime; the
import line in `js/network/index.js` picks which. Both are fully self-
contained: no CDN fetch at runtime, no `esm.sh` waterfall.

- Upstream: https://github.com/dmotz/trystero (this is the
  `@trystero-p2p` community fork on npm; the npm package itself doesn't
  link back to a repo, but it's the maintained ESM successor to the
  original `trystero` package.)
- Version:  0.24.0
- Tarballs:
  - `@trystero-p2p/torrent`  shasum 717c1017c1cf28f346e09079c31603201e383e3a
  - `@trystero-p2p/nostr`    shasum df6dddedd529af59e0992b0094c0a90f2409dfa5
  - `@trystero-p2p/core`     shasum 43e5672d4c1d3298ee88d8327440bf803d95908b
  - `@noble/secp256k1@3.1.0` shasum 92d7a857b400a3faab62863bb311b3bd2e4ef032
- License:  MIT (see each subdir's LICENSE)

Layout:
- `torrent/index.mjs` — BitTorrent-tracker strategy entry point.
- `nostr/index.mjs`   — Nostr-relay strategy entry point.
- `core/*.mjs`        — runtime helpers used by both strategies.
- `noble-secp256k1/index.js` — Schnorr signing for nostr's relay
  events. Pure ESM, zero deps, single file.

Patches applied at vendor time:
1. Bare-specifier cross-package imports rewritten to relative paths:
   - `torrent/index.mjs`: `@trystero-p2p/core` → `../core/index.mjs`
   - `nostr/index.mjs`: `@trystero-p2p/core` → `../core/index.mjs`,
     `@noble/secp256k1` → `../noble-secp256k1/index.js`
2. Trackers below removed from torrent's `defaultRelayUrls` because
   their WebSocket connections consistently fail. To add or remove an
   entry, edit the `DENIED_TRACKER_HOSTS` array in `build.sh` and re-
   run. Matching is hostname-only, so any port/path suffix is ignored.
  - `tracker.btorrent.xyz`
  - `tracker.files.fm`
  - `tracker.webtorrent.dev`

Reproduce:
```
vendor/trystero/build.sh                       # default version + tracker filters
TRYSTERO_VERSION=0.24.0 vendor/trystero/build.sh   # pin a specific version
```

Updating: bump `TRYSTERO_VERSION` in `build.sh` (or pass it via env),
run the script, commit the diff under `vendor/trystero/`. The script
re-applies all patches automatically. If upstream renames a bare
specifier or restructures `dist/`, `build.sh` will `die` loudly rather
than silently producing a broken bundle.
