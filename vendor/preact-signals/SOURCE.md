# @preact/signals-core (reactive engine)

Vendored from npm `@preact/signals-core` **v1.14.3** — the framework-agnostic
fine-grained reactivity core (signal/computed/effect/batch). Pure JS, no DOM.

`signals-core.mjs` is the ESM dist (copied verbatim); `signals-core.d.ts` /
`signals-core.d.mts` its types. Consumed ONLY through `sdk/gui/reactive.ts`, a
TC39-Signal-shaped seam — widgets never import this directly, so swapping to the
native `Signal` later touches one file.

## Rebuild
```sh
bun add -d @preact/signals-core
cp node_modules/@preact/signals-core/dist/signals-core.mjs  vendor/preact-signals/
cp node_modules/@preact/signals-core/dist/signals-core.d.ts vendor/preact-signals/
cp vendor/preact-signals/signals-core.d.ts vendor/preact-signals/signals-core.d.mts
```
