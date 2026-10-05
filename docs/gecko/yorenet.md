# YoreNet documents in Surf

YoreNet web protocol v2 carries complete HTML documents. The publisher resolves
the deployed file, runs its Wren blocks, then compiles Markdown and supplies the
document wrapper. Complete `.html` / `.htm` documents retain their authored
structure; HTML fragments receive the shared wrapper without Markdown parsing.
There is no v1 negotiation or fallback. Both peers must run v2.

Surf's iframe consumes that HTML through `srcdoc`. Gecko receives it through
the existing virtual HTTP gateway. Neither reader interprets Markdown. The
local-file and Spin preview paths remain separate from published YoreNet pages.

## Reader appearance and policy

Both readers use the bundled Cairo, Workbench, and VT323 fonts and the shared
YoreUI native-control styles in `sdk/platform/renderer/dom/web-theme.ts`.
The reader's current accent and light/dark preference update existing controls
without reloading the document. Gecko installs user-agent styles; the iframe
uses an early CSS layer so authored declarations take precedence.

The gateway reserves `/.yore/fonts.css` and `/.yore/fonts/<basename>` for bundled
application fonts. This route never exposes the reader's VFS. Iframe font links
resolve against the installed application URL, including preview subpaths.

Published pages run no client JavaScript in either engine. Both apply
`allow-same-origin allow-forms` sandbox permissions and CSP that disallows
scripts, objects, and base URL changes. Wren runs only on the publisher.

## Navigation and forms

The iframe intercepts links and form submissions and resolves them against the
current YoreNet URL. It includes the clicked submitter's fields and honors its
`formaction` / `formmethod` overrides.

Gecko follows relative HTTP links natively. Explicit `yore://` links and form
actions become reserved gateway URLs whose path contains the original target.
The gateway resolves that target through the YoreNet roster and returns a 307
redirect, preserving POST bodies. Keeping the target in the path matters:
native GET forms replace an action's query string with the submitted fields.
POST action queries remain available through Wren's `Req.query`.

HEAD checks whether the published page exists without running Wren. It cannot
increment a counter or repeat another page mutation. Missing pages return 404
through the gateway.

## Verification

Run the same-document comparison with the pinned candidate:

```sh
node scripts/e2e/surf-yorenet-probe.mjs \
  http://127.0.0.1:8845 docs/gecko/candidate-19cd322.json /tmp/yorenet-probe
```

The probe uses only the repository-pinned agent-browser CLI. It publishes real
VFS pages and exercises the normal YoreNet SELF request path, then opens those
pages in both Surf engines. It checks Markdown, Wren output, bundled fonts,
relative and explicit links, public-key links, GET/POST and submitter actions,
HEAD mutation avoidance, script blocking, native dropdown selection, authored
HTML/CSS, and live accent changes preserving text selection.

Set `YORE_PROBE_PEERS=1` to run the same comparison with an independent publisher
browser. This mode uses real network probes and relay discovery, checks that the
two identities differ and the reader has no local fixture, and verifies remote
GET/HEAD/POST entries in the publisher's web request log. Both browser processes
run on the test host; this does not exercise a connection across different NATs.

The comparison records computed fonts, sizes, colors, backgrounds, and padding
as well as screenshots. Matching document styles do not imply pixel-identical
engines: intrinsic input widths, line metrics, and font rasterization can differ.
The initial SELF investigation did not discover another peer. The follow-up
[two-peer report](./candidate-19cd322-yorenet-peers.json) passes 98 checks using
real relay discovery and WebRTC between independent browser processes with
different identities. The reader has no local fixture. The publisher records
the iframe's incoming page RPCs and Gecko's requests through its virtual HTTP
gateway (which serves its own pages through SELF). Both processes ran on one
host, so cross-machine/NAT traversal remains outside this evidence.

The existing `surf-gecko-probe.mjs` remains the WebGL, popup, and browser UI
regression check. This document change needs no new engine build or disc
promotion; the candidate pointer identifies the tested bytes.

The verified run passed all 93 document-comparison checks and all 55 checks in
the WebGL-first Gecko regression. Repository lint, formatting, and typecheck
passed; the isolated test suite passed 6,528 tests with 31 skipped.
