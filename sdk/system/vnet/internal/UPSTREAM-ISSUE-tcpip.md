# tcpip.js interface-removal lwIP corruption — FIXED IN-REPO (pc#433)

**Status: resolved locally — NOT filed upstream.** The lwIP `MEMP_SYS_TIMEOUT`
corruption from `stack.interfaces.remove(bridge)` is fixed in our **vendored**
`vendor/tcpip.wasm` by adding the bridge teardown lwIP never had (cancel the FDB
aging `sys_timeout` on remove). Full write-up, root cause, the two source
patches, and the rebuild steps live in **`vendor/tcpip/WASM-PATCH.md`**.

Why not `bun patch`: the leak is C compiled into `tcpip.wasm`, and bun's patch
format doesn't carry binary files (verified), so the wasm is a source-rebuilt
committed artifact (like `vendor/doom`, `vendor/wren`) — see WASM-PATCH.md.

Regression gate: `sdk/system/vnet/internal/tap-pool.test.ts` drives a real Linux TCP handshake
through a removed+recreated bridge against the actual stack. The `tap-pool.js`
lease design is retained (stable slot reuse), but it is no longer load-bearing
for correctness — `interfaces.remove()` is safe again.
