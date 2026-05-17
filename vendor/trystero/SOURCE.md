# Vendored Trystero — provenance

Vendored by `vendor/trystero/build.sh` on 2026-05-17T19:05:32Z.

**Do not hand-edit files in this directory — re-run `build.sh` instead.**
The script is the source of truth. Hand-edits are silently clobbered on
the next re-vendor.

Trystero is a WebRTC peer-to-peer matchmaking library. We use the
`torrent` strategy (BitTorrent WebSocket trackers for signaling, WebRTC
for data). Imported statically by `js/network/index.js` — no CDN fetch
at runtime, no esm.sh waterfall.

- Upstream: https://github.com/dmotz/trystero (this is the
  `@trystero-p2p` community fork on npm; the npm package itself doesn't
  link back to a repo, but it's the maintained ESM successor to the
  original `trystero` package's `trystero/torrent` subpath.)
- Version:  0.24.0
- Tarballs:
  - `@trystero-p2p/torrent` shasum 717c1017c1cf28f346e09079c31603201e383e3a
  - `@trystero-p2p/core`    shasum 43e5672d4c1d3298ee88d8327440bf803d95908b
- License:  MIT (see core/LICENSE and torrent/LICENSE)

Layout:
- `torrent/index.mjs` — strategy entry point (exports `joinRoom`,
  `selfId`, `getRelaySockets`, etc.). The original bare
  `@trystero-p2p/core` import was rewritten at vendor time to a relative
  `../core/index.mjs` so the bundle is self-contained.
- `core/*.mjs` — runtime helpers reached via relative imports already
  in the published tarball.

Patches applied at vendor time:
1. Cross-package import in `torrent/index.mjs` rewritten to relative.
2. Trackers below removed from `defaultRelayUrls` because their
   WebSocket connections consistently fail. To add or remove an entry,
   edit the `DENIED_TRACKER_HOSTS` array in `build.sh` and re-run.
   Matching is hostname-only, so any port/path suffix is ignored.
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
re-applies all patches automatically. If upstream renames the bare
specifier or restructures `dist/`, `build.sh` will `die` loudly rather
than silently producing a broken bundle.
