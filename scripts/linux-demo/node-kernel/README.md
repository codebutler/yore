# node-kernel — boot the linux-wasm guest from Node (no browser)

Boots `vendor/linux-wasm/vmlinux.wasm` to a guest root shell under Node, reusing
pc's browser runtime (`js/linux/boot.js`, the 9P stack, the vendored runtime)
unchanged. It shims the three browser globals the runtime needs — `Worker`
(over `node:worker_threads`), a worker-side `self`, and `fetch` over `file://`.

## Use

```sh
# Interactive shell (Ctrl-] to quit). Drop --no-nix for the full /nix closure.
node --no-warnings scripts/linux-demo/node-kernel/attach.mjs --no-nix

# Playwright-free smoke test (boot + 9P read/write/ls + nix-env -iA sl).
node --no-warnings scripts/linux-demo/node-kernel/smoke-node.mjs

# Unit tests for the shims + worker bridge.
node --no-warnings --test scripts/linux-demo/node-kernel/*.test.mjs
```

## Programmatic (expect API)

```js
import { bootNode } from "./boot-node.mjs";
const s = await bootNode({ nix: true });   // or { vfs }, { seed }, { nix:false }
await s.waitForPrompt();
s.send("uname -a\n");
await s.waitForOutput(/Linux/);
s.kill();
```

`bootNode` returns `{ handle, consoleCount, console(n), snapshot(n), send(s,n),
waitForOutput(re,ms,n), waitForPrompt(ms,n), kill() }`. `waitForPrompt` throws
`Error("KERNEL_PANIC")` on a boot panic.

## How it works

`web-shims.mjs` installs `globalThis.Worker` (a facade spawning
`worker-bootstrap.mjs`) and a `file://`-aware `fetch`. `worker-bootstrap.mjs`
installs `self` and imports the real `kernel-worker.js`. `boot-node.mjs` calls
the existing `bootLinux()` with `MemVfs` + the nix closure store + the nix-cache
export (same wiring as `js/linux/kernel-service.js`). No runtime files are
modified.
