#!/usr/bin/env python3
# Static dev server that disables HTTP caching so a browser reload picks
# up edited modules. Stock `python3 -m http.server` sends no Cache-Control,
# which lets the browser cache JS modules indefinitely — and ES module
# imports cache so hard that a normal reload won't fetch them again.
#
# Also sets COOP/COEP so the page is cross-origin isolated — that enables
# SharedArrayBuffer, which the Terminal's WASI worker+futex bridge (route B,
# js/kernel/wasi/) needs to run real coreutils. GitHub Pages can't set these
# headers, so production uses coi-serviceworker (gated on issue #72); this
# dev server provides them directly.
#
# Usage: python3 dev-server.py [port]   (default 8000)

import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        # Cross-origin isolation → SharedArrayBuffer (the Terminal's WASI
        # worker+futex bridge). Prod (GitHub Pages) gets these via the
        # coi-serviceworker registered in index.html; this serves them directly.
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    with ThreadingHTTPServer(('', port), NoCacheHandler) as httpd:
        print(f'serving on http://localhost:{port} (no-cache)')
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
