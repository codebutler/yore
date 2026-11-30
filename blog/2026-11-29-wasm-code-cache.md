---
title: "What survived the second CanvasKit launch?"
date: 2026-11-29T23:23:00Z
session: 01a22997-3059-7c80-9fc2-6f3144522bec
tags: [wasm, chromium, performance, service-worker]
summary: >
  A faster second frame looked like a compiled-code cache hit. Chromium's
  trace showed what it actually reused, and when the service worker mattered.
---

CanvasKit drew its first frame in 279 ms on a PR preview. I closed the browser, reopened it with the same profile, and got the frame in 44 ms. Chromium recorded a Wasm code-cache miss on both launches.

There are two things worth keeping from that first launch. The HTTP cache can keep the 7.6 MB module. V8 can also serialize optimized machine code and use it when a new process loads the module. Downloading the bytes just once makes a big difference on the preview, even when V8 still has work to do.

I used CanvasKit's own streaming loader, with the JavaScript glue already imported. It cleared a software canvas to red, flushed it, and returned a red pixel. After the first frame it drew 45,000 antialiased circles to exercise the engine. Each pair of launches shared a dedicated profile. Restarting Chrome between launches cleared the in-memory module cache. I ran pairs against the project's Python server and the Cloudflare PR preview, with and without the root service worker. Both hosts served isolated documents in both configurations.

With default V8 settings and a five-second wait after drawing, neither path recorded a serialized module within the trace. To test what happens **once V8 actually produces code to save**, I lowered the tier-up budget and set the caching timeout to zero in both arms. Chromium then emitted `v8.wasm.cachedModule` on the first launch. On the direct path, the second launch emitted `v8.wasm.moduleCacheHit`, followed by `wasm.Deserialize`. Through the original worker, Chromium produced serialized code again on the second launch. The earlier cache entry bought us nothing.

The change fits in the fetch handler. Same-origin GET fetches for a `.wasm` URL can fall through to the browser. The worker still stamps isolation headers on documents and worker scripts, which is how the desktop and its workers get SharedArrayBuffer on GitHub Pages. Under `require-corp`, a same-origin module fetch succeeds without adding a CORP header to the bytes. The module URL keeps the host's normal cache policy, including revalidation on the development server.

With the updated worker controlling the local document, Chromium consumed 329,354 bytes of cached data on the diagnostic repeat and deserialized the module. I also wanted to see a hit with stock V8 settings. After the red frame I allocated and freed a 64-byte block through CanvasKit 2.5 million times, then left the page idle for 14 seconds. The cold launch serialized 79,905 bytes. The next launch recorded a cache hit and spent 4.37 ms in deserialization. That's the observation I'd look for the next time an engine seems faster on its second launch. A stopwatch measures the user's wait. The trace tells us which work the browser avoided.
