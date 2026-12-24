# tcpip.wasm downstream history

The former pc-local Wasm patch stack has been removed. Its fixes now live as
reviewable source in Eric's `codebutler/tcpip.js` fork.

`build-wasm.sh` pins and builds commit
`36c026ccbf17c052abd508f6d9e5efa9c113f329`; it applies no pc-local patches.
The original `chipmk/tcpip.js` repository remains read-only provenance and must
never receive issues, pull requests, comments, or any other communication.

See `SOURCE.md` and `build-wasm.sh` for the reproducible build.
