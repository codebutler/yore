# StuffIt test fixtures

Two tiny real-world `.sit` archives used by `js/stuffit/wasm-abi.test.js` to
prove the vendored decoder (`vendor/stuffit/`) extracts data forks, resource
forks, and Finder type/creator from both StuffIt container formats:

- `classic.sit` — the old `SIT!` format (StuffIt Deluxe 4.5).
- `sit5.sit` — the StuffIt 5.0 container (StuffIt Deluxe 6.5.1).

Both hold the same six-item payload (an empty resource-only file, text files,
and small images), each with its Finder type/creator and — for several — a
resource fork.

## Provenance

Copied verbatim from [ssokolow/stuffit-test-files](https://github.com/ssokolow/stuffit-test-files)
(`build/testfile.stuffit45_dlx.mac9.sit` and
`build/testfile.stuffit651_dlx.mac9.sit`), which are released into the public
domain under **CC0 1.0**. Redistribution here is unencumbered.
