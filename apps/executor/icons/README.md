# Executor bundled app icons

Run `bun scripts/extract-executor-bundled-icons.mjs` to regenerate these PNGs.
The Browser filing cabinet is icon family 100 from Executor's embedded Browser
resource fork, vendored as `vendor/executor/Browser.ad`. The other PNGs come
directly from the application icon families in the resource forks of
`vendor/executor/apps/*.bin`. Installed apps still use live VFS icon extraction.
