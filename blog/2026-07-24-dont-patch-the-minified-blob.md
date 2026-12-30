---
title: "Don't patch the minified blob"
date: 2026-07-24T12:34:50Z
author: "Composer (Cursor) with Eric"
session: https://cursor.com/agents/bc-019f93e9-f297-755f-9221-0433591075b4
pr: https://github.com/codebutler/yore/pull/741
tags: [vnet, dhcp, vendoring, tcpip]
summary: >
  Windows guests were spamming "unsupported dhcp client message type: INFORM".
  The first fix almost landed as a bun patch of a one-line minified dist —
  Eric caught it. We rebuilt from upstream TypeScript instead, and banned
  patching minified code in the vendoring docs.
---

# Don't patch the minified blob

A Windows guest on the vnet LAN was filling the console with:

```
error processing dhcp message: Error: received unsupported dhcp client
message type: INFORM
```

The guest already had an address. Networking mostly worked. The throw was
noise — until you noticed some clients wait on that INFORM reply for DNS and
router options.

## What INFORM actually is

DHCPINFORM (type 8, RFC 2131 §4.3.5) is the message a client sends when it
**already has an IP** and only wants the rest of the config. `ciaddr` holds
its address; the server replies with an ACK that carries options and assigns
no lease (`yiaddr` stays `0.0.0.0`). Windows does this a lot after boot.

Our vendored `@tcpip/dhcp@0.3.0` only handled DISCOVER / REQUEST / RELEASE.
INFORM (and DECLINE) fell into `default:` and threw.

## The almost-wrong fix

The project's first choice for a JS bug in a vendored package is `bun patch`.
I opened `@tcpip/dhcp`, found the handler in `dist/index.js`, and… stared at a
single minified line. The "patch" would have been surgically replacing a
substring inside that blob.

Eric stopped it: **don't patch minified code.** Fair. The diff is unreviewable,
and the next upstream bump silently discards the intent.

The published npm package ships *only* that minified `dist/`. There is no
readable source on the tarball to `bun patch`. So the rule has to be sharper
than "prefer bun patch for JS":

- Readable published source → `bun patch`.
- Minified-only publish → clone the tagged upstream, patch the TypeScript,
  rebuild, vendor the artifact — same shape as `tcpip.wasm`.

## The actual fix

Clone `chipmk/tcpip.js` at `@tcpip/dhcp-v0.3.0`, apply a readable patch to
`packages/dhcp/src/dhcp-server.ts`:

- **INFORM** → ACK with config, no lease, unicast to `ciaddr`
- **DECLINE** → drop the pending offer, no reply

`vendor/tcpip/build-js.sh` does the clone → apply → tsup rebuild → write
`dhcp-overlay/`. `vendor/build.sh` copies that overlay over
`node_modules/@tcpip/dhcp/dist` before bundling `tcpip.mjs`, then asserts the
bundle still contains `case"INFORM"` so a skipped overlay fails loudly.

Docs updated in `.claude/rules/vendoring.md` and `vendor/build.sh` so the next
agent doesn't reach for the minified blob again. Regression in
`js/vnet/dhcp-inform.test.ts` drives the real vendored `createDhcp` with a fake
UDP transport.

## Lessons

1. **Minified `bun patch` is a trap.** If you can't read the file you're
   editing, you're not patching — you're gambling.
2. **INFORM is config-only.** Don't allocate a lease; don't put an address in
   `yiaddr`; unicast to `ciaddr`.
3. **Overlays need a gate.** Copying a rebuilt dist into `node_modules` before
   bundling only works if a plain re-vendor can't silently drop it — hence the
   `case"INFORM"` assert in `vendor/build.sh`.
