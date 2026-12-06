# Portable Glyphs factory boundary

**Issue:** #2266

`apps/glyphs/index.ts` is the real factory. It consumes `ToolkitAppContext`
from `sdk/system/windows/toolkit.ts`: an app ID and process-scoped window
services. The full desktop `AppFactoryContext` extends this contract. Native
hosts supply the same window lifecycle, without fabricated VFS or catalog
services. The legacy `toolkit-app.ts` entry continues to export this lifecycle
alongside its existing instance/document helpers.

The flat public widget entries (`sdk/gui/window.ts`, `box.ts`, `sidebar.ts`,
`tile-grid.ts`, etc.) export the same classes as `toolkit.ts` independently of
its full widget catalog. The graph gate follows runtime **and type-only**
imports, including lazy imports. It forbids the desktop bridge, Wren, DOM
realization, and the unrelated editor/web/engine widget catalog. Shared kernel
editing controllers remain real dependencies; this change does not replace
or stub them.

Checks:

```sh
bun scripts/native/scriptc/glyphs-graph.mjs
bun test scripts/native/scriptc/glyphs-graph.test.mjs sdk/system/windows/internal/toolkit-app.test.ts
bun scripts/native/scriptc/glyphs-types.mjs
```

The last command checks `tsconfig.glyphs.nodom.json` against the cached pinned
compiler's actual declarations, without installing or rebuilding anything.
Neither DOM nor webworker libraries nor implicit ambient packages are loaded.
It reports **raw tsc** diagnostics, which differ from scriptc preflight's
filtered diagnostics. At compiler dbfc88bf8d66b1600626bd6ba54711f01ef7c338,
raw tsc reports six Promise rejection-variance diagnostics and one unknown JSON
input diagnostic. The compiler itself passes preflight on this factory graph.
Promise rejection values are intentionally preserved, including arbitrary
non-Error cancellation values.

Native lowering then hits an independently reproduced compiler error:
`InternalCompilerError: forwarded-only tuple 'args' read as a value`. This
minimal control passes when the final prototype read is removed:

```ts
export class Receiver {
  handle(value: number, listener: (value: number) => void): void {
    listener(value);
  }
}
export class Forwarder {
  constructor(readonly receiver: Receiver) {}
  forward(...args: Parameters<Receiver["handle"]>): void {
    this.receiver.handle(...args);
  }
}
new Forwarder(new Receiver()).forward(42, (value) => console.log(value));
export const original = Receiver.prototype.handle;
```

`scriptc-cli coverage <repro.ts> --print=diagnostics` fails in
`class-callbacks.js`'s spread lowering on both the pinned compiler and the
existing experimental compiler c086eff8ceeb1eaf05d692243e4bca7c9484c8c6.
No compiler pin or declaration is changed by the portable boundary work.
A native rendered/interactive acceptance pass is separate from these gates.
