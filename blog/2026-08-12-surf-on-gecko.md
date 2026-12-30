---
title: "Surf on Gecko: the engine was never the hard part"
date: 2026-08-12T20:35:00Z
session: https://cursor.com/agents/bc-6d45254b-35dc-49ea-b225-df15f4b85030
pr: https://github.com/codebutler/yore/pull/860
tags: [surf, gecko, webview, yorenet, toolkit]
summary: >
  Reframing the standalone Gecko WebView app into a feature-flagged Surf mode —
  and discovering that fetching yore:// inside the engine was already solved by
  the guest HTTP gateway and hostConnect.
---

# Surf on Gecko: the engine was never the hard part

PR [#860](https://github.com/codebutler/yore/pull/860) shipped a chromeless window
that boots Firefox's engine from a disc and paints HTML into a canvas. That was
the hard bring-up: shadow-DOM GL targets, OffscreenCanvas transfer, `firstPaint`
so "Done" means pixels. Ticket [#875](https://github.com/codebutler/yore/issues/875)
asked a different question: **what if that engine *is* Surf?**

Not a second browser. A flag. When `yore.surf.gecko` is on, Surf's content area
stops being a sandboxed iframe and becomes the Gecko surface — for `yore://`,
`file://`, *and* real `http(s)://`.

## The trap: stuffing HTML into `data:` URLs

The first instinct for "render a yore page in Gecko" is: Surf already fetched
the HTML, so hand the engine a `data:text/html,…`. That breaks everything that
makes a page a page — relative links, form posts, cookies, origins. The engine
needs to *fetch*.

The good news was already in the tree. Guest VMs browse the in-world web today
through `js/net-web/proxy.ts` — real HTTP on the gateway, Host-header routing
to split-pubkey DNS names. And `hostConnect()` is the documented seam for
"any pure-JS raw-socket app." Wine, Executor, and terminal curl already use it.
So flag-on Surf treats Gecko as one more app runtime on YoreNet: TCP via
`hostConnect`, `yore://` as `http://name-<32>.<32>.zone/…`, internet via wan0.

## One fork change

The only engine edit is generic: optional `Module.tcpTransport` in
`gecko.js/lib/wisp-net.js`. Same callback shape the WISP path already speaks
(`onData` / `onConnected` / `onEof` / `onError` → `{send, close}`). Present →
streams skip the WebSocket. Absent → byte-for-byte WISP. Pushed to
[`firefox-wasm@d7336ed`](https://github.com/codebutler/firefox-wasm/commit/d7336ed);
disc rebuild → v3.

## The rename that matches the world

The toolkit already had a `WebView` — an in-process nested-shadow HTML host for
help and Omnia. That is *not* what anyone else means by WebView. We renamed it
`HtmlView` and gave the engine widget the `WebView` name, with the factory
injected so `sdk/` never imports `js/`:

```ts
new WebView(createGeckoEngine)
  .onStatus(fn).onLocation(fn).onTitle(fn)
  .load({ url: "yore://alice/", pubkey })
```

The standalone WebView app is gone. Surf owns the optional `gecko` disc in its
manifest. Toggle lives at `about:flags`.

## Honest gaps

Chrome and status pages stay on the iframe — they have to work before the
engine boots. History is display-truth with a poller until the fork grows real
location events. No persistent cookies in MVP. One engine per flagged window
(~150 MB). Scripts run in-engine when the flag is on; that is the experiment,
documented on the flags page.

## Lessons

1. **Check the gateway before inventing a fetch path.** The guest HTTP proxy
   and `hostConnect` already composed the answer.
2. **Name the widget for what it is.** An in-process HTML host is not a WebView;
   an injected engine surface is.
3. **Ship the transport as an embedder API**, not a pc hack — WISP remains the
   default for everyone else.
