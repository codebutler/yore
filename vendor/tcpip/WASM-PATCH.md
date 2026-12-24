# tcpip.wasm downstream history

The former pc-local Wasm patch stack has been removed. Its fixes now live as
reviewable source in Eric's `codebutler/tcpip.js` fork.

`build-wasm.sh` pins and builds commit
`698cc429cd59da127066da2a511247289072b1b4`; it applies no pc-local patches.
The original `chipmk/tcpip.js` repository remains read-only provenance and must
never receive issues, pull requests, comments, or any other communication.

The vendored file was built with the fork's own toolchain, the container
`ghcr.io/webassembly/wasi-sdk:wasi-sdk-24`. Homebrew's LLVM has no compiler
runtime for WebAssembly: what it builds asks for `__muloti4` and does not load.

See `SOURCE.md` and `build-wasm.sh` for the reproducible build.
