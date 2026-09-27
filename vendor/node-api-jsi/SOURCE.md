# Maintained Node-API JSI binding

Source: https://github.com/microsoft/node-api-jsi at
`4b8a4a59c4e1b7b988b809dedffd89a7662aa785`.
`manifest.json` records each original file's Git blob and SHA256, source URL,
and the reviewed patch's exact outputs. `upstream/` contains only the JSI,
Node-API and runtime/API-loader sources needed by the Bun integration. No
Hermes/V8 runtime is vendored or built.

Three React Native CallInvoker/support headers are pinned separately to
`facebook/react-native@d7ff82ebe4ed5155b955fd60b31e02bbc76a3c66` under `support/`.
They supply maintained binding declarations, not a React UI runtime. Microsoft,
Node.js and Meta license files are included (`LICENSE`,
`upstream/node-api/LICENSE`, `licenses/react-native-LICENSE`).

## Reproduce

```sh
bun scripts/native/vendor-skia-sources.mjs
bun scripts/native/vendor-skia-sources.mjs --refresh --cache /path/to/source-cache --fetch
# Later offline refresh from the verified content-addressed source cache:
bun scripts/native/vendor-skia-sources.mjs --refresh --cache /path/to/source-cache
bun scripts/native/build-skia-dependencies.mjs --cache /path/to/native-cache --build
```

Never edit `upstream/` by hand. Refresh stages verified originals, applies
readable patches, verifies installed hashes, then copies them into the tree.
All downloads are explicit build-time actions. Runtime uses Bun's existing
`napi_env`, preserving TypeScript/module loading, timers and Bun SQLite.

`patches/native-state-ownership.patch` fixes leaked heap wrappers around
`shared_ptr<jsi::NativeState>` on replacement/finalization and retains RAII
ownership until `napi_wrap` succeeds. SHA256:
`3711b6fe340fa9e14e2bdd78bf311cbc9d190e493459addddb1bffaaf1db15ea`.
Actual Bun controls exercised replacement, clearing, injected wrap failure,
GC, callbacks/reentry, worker runtime and orderly teardown. The original
control leaked state on failed wrapping; the patched control released it.

## Explicit remaining limits

This is not a complete production adapter. Bun lacks the optional
`jsr_queue_microtask` extension: JSI queueMicrotask throws; the upstream drain
fallback does not drive Bun microtasks. A host must deliberately arrange real
asynchronous scheduling. External memory pressure accounting is unimplemented.
HostObject strict assignment reports failure after its setter runs. Global
HostObject/fatal-exit ownership needs a deliberate contract; an uncaught
top-level exception in the scratch control bypassed expected cleanup, while
caught failure and `process.exitCode` cleaned normally.

The static library also needs host-supplied symbol resolution and explicit
persistent API/TLS lifetime. No fake runtime scheduler or production host is
introduced by this foundation. The NativeState patch does not claim to solve
these other gaps.
