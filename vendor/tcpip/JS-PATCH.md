# vendor/tcpip — source-patched `@tcpip/dhcp` (DHCP INFORM)

`@tcpip/dhcp@0.3.0` (bundled into `vendor/tcpip/tcpip.mjs`) only handled
DHCP DISCOVER / REQUEST / RELEASE. A client that already has an IP and wants
configuration options sends **DHCPINFORM** (RFC 2131 §4.3.5) — Windows guests
do this routinely after boot. The server fell into `default:` and threw:

```
error processing dhcp message: Error: received unsupported dhcp client message type: INFORM
```

Networking often still worked (the guest already had an address from the
earlier ACK); the throw was console noise, and some clients wait on the INFORM
reply for DNS / router options.

## Why not `bun patch`?

The published npm package ships **only a minified `dist/`**. Patching that
blob produces an unreviewable one-line diff that bitrots on the next version
bump. Project rule (see `.claude/rules/vendoring.md`): **never bun-patch or
hand-edit minified output**. When a package only publishes minified dist,
clone the tagged upstream source, patch the TypeScript, rebuild, and vendor
the rebuilt artifact — same shape as the wasm path in `WASM-PATCH.md`.

## The fix

Readable patch against upstream TypeScript:

- `js-patches/0001-dhcp-inform-and-decline.patch` — applied to
  `packages/dhcp/src/dhcp-server.ts` at tag `@tcpip/dhcp-v0.3.0`
  - **INFORM** → ACK with config options, `yiaddr = 0.0.0.0`, no lease,
    unicast to `ciaddr`
  - **DECLINE** → drop the pending offer, no reply (also used to throw)

Rebuild script: `build-js.sh` clones that tag, applies every patch under
`js-patches/`, rebuilds with tsup (standalone — rewrites `workspace:*` deps
to the published `@tcpip/transport` / `@tcpip/wire` versions), and writes
the result to `dhcp-overlay/`.

`vendor/build.sh` copies `dhcp-overlay/` over `node_modules/@tcpip/dhcp/dist`
before bundling `tcpip.mjs`, then asserts the bundle contains
`case"INFORM"` so a skipped overlay fails loudly.

## Rebuild

```bash
bash vendor/tcpip/build-js.sh          # refresh overlay + rebundle tcpip.mjs
# or
bash vendor/tcpip/build-js.sh --no-bundle
bash vendor/build.sh tcpip             # apply overlay + bundle only
```

Needs network (git clone + bun install of build deps). No emscripten /
wasi-sdk — plain `bun` + `tsup` is enough.

## Prove it

`js/vnet/dhcp-inform.test.ts` drives the real vendored `createDhcp` with a
fake UDP transport: send INFORM → expect ACK, no throw; send DECLINE → no
throw / no reply.
