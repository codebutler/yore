#!/usr/bin/env python3
# Static dev server that disables HTTP caching so a browser reload picks
# up edited modules. Stock `python3 -m http.server` sends no Cache-Control,
# which lets the browser cache JS modules indefinitely — and ES module
# imports cache so hard that a normal reload won't fetch them again.
#
# Also sets COOP/COEP so the page is cross-origin isolated — that enables
# SharedArrayBuffer, which the Terminal's WASI worker+futex bridge (route B,
# sdk/system/kernel/internal/wasi/) needs to run real coreutils. GitHub Pages can't set these
# headers, so production stamps them in sw.js
# (registered by boot.js before any module loads); this serves them directly.
#
# Usage: python3 dev-server.py [port]   (default 8000, loopback only)

import sys
import mimetypes
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# Python maps `.ts` → `text/vnd.trolltech.linguist` (Qt). That makes the
# browser refuse the module if the SW hasn't claimed the page yet. Serve
# as JS MIME so the fetch succeeds; the SW still transpiles once active.
mimetypes.add_type("text/javascript", ".ts")
mimetypes.add_type("text/javascript", ".tsx")
mimetypes.add_type("text/javascript", ".mts")


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        if self.path.startswith('/vendor/'):
            # `/vendor/` is immutable third-party build artifacts (never
            # hand-edited; rebuilt out-of-band and re-vendored deliberately).
            # `no-cache` lets the browser STORE them but ALWAYS revalidate:
            # SimpleHTTPRequestHandler sends Last-Modified and answers
            # If-Modified-Since with 304 (no body) when the file is unchanged,
            # and a fresh 200 the moment its mtime changes. That stops the Linux
            # app from re-DOWNLOADING the whole kernel-worker module graph (it
            # spawns one module Worker per guest task/kthread, and a module
            # worker re-fetches its entire import graph on construction) plus the
            # 6MB vmlinux.wasm / 27MB store.json on every boot — WITHOUT the
            # staleness trap of max-age/immutable: a normal reload still picks up
            # a re-vendor, no hard reload needed. (Validation is mtime-based, not
            # ETag — SimpleHTTPRequestHandler emits no ETag; 1s granularity is
            # fine here since re-vendoring bumps mtime.)
            self.send_header('Cache-Control', 'no-cache')
        else:
            # Live-edited source: never cache, so a plain reload picks up edits.
            self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Expires', '0')
        # Cross-origin isolation → SharedArrayBuffer (the Terminal's WASI
        # worker+futex bridge). Prod (GitHub Pages) gets these via the
        # sw.js isolation stamp (see boot.js); this serves them directly.
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        # JS Self-Profiling (#859): lets a page sample its OWN main thread with
        # `new Profiler(...)`. This is the only way to attribute a multi-second
        # main-thread stall from inside the page — nothing running ON the
        # stalled thread can observe it, and the sampler runs outside it. A
        # stall with no JS frames in the profile is native/IPC time, which is
        # itself the answer. Dev-only; prod is unaffected.
        self.send_header('Document-Policy', 'js-profiling')
        super().end_headers()


class BurstTolerantServer(ThreadingHTTPServer):
    # socketserver's default listen backlog is 5. This server speaks HTTP/1.0
    # (one TCP connection per request) and a cold boot asks for ~450 modules
    # at once, so a fresh page load overflowed the backlog and the kernel
    # dropped connections at random. The browser caches a failed module fetch
    # for the life of the document, so ONE drop anywhere in the graph killed
    # the whole boot ("Failed to fetch dynamically imported module …/main.ts")
    # on roughly a third of fresh loads, with a different module each time.
    request_queue_size = 1024


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    with BurstTolerantServer(('127.0.0.1', port), NoCacheHandler) as httpd:
        print(f'serving on http://127.0.0.1:{port} (no-cache)')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
