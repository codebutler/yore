# YoreNet documents in Surf

YoreNet web protocol v2 carries complete HTML documents. The publisher resolves
the deployed file, runs its Wren blocks, then compiles Markdown and supplies the
document wrapper. Complete `.html` / `.htm` documents retain their authored
structure; HTML fragments receive the shared wrapper without Markdown parsing.
There is no v1 negotiation or fallback. Both peers must run v2.

Surf uses Gecko exclusively and receives HTML through the virtual HTTP
gateway. The browser does not interpret Markdown. Local files use the same
document wrapper and bundled-font routes, served through their local gateway.
Spin’s editor preview remains separate from published YoreNet pages.

## Reader appearance and policy

Gecko uses the bundled Cairo, Workbench, and VT323 fonts and the shared
YoreUI native-control styles in `sdk/platform/renderer/dom/web-theme.ts`.
The reader's current accent and light/dark preference update existing controls
without reloading the document. Gecko installs user-agent styles, so authored
declarations take precedence.

The gateway reserves `/.yore/fonts.css` and `/.yore/fonts/<basename>` for bundled
application fonts. This route never exposes the reader's VFS.

Published pages run no client JavaScript. The gateway applies
`allow-same-origin allow-forms` sandbox permissions and CSP that disallows
scripts, objects, and base URL changes. Wren runs only on the publisher.

## Navigation and forms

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

Run the document and navigation checks with the pinned candidate:

```sh
node scripts/e2e/surf-yorenet-probe.mjs \
  http://127.0.0.1:8845 docs/gecko/candidate-19cd322.json /tmp/yorenet-probe
```

The probe uses only the repository-pinned agent-browser CLI. It publishes real
VFS pages and exercises the normal YoreNet SELF request path, then opens those
pages in Gecko without an opt-in flag. It checks Markdown, Wren output, bundled fonts,
relative and explicit links, public-key links, GET/POST and submitter actions,
HEAD mutation avoidance, script blocking, native dropdown selection, authored
HTML/CSS, and live accent changes preserving text selection.

Set `YORE_PROBE_PEERS=1` to run the same checks with an independent publisher
browser. This mode uses real network probes and relay discovery, checks that the
two identities differ and the reader has no local fixture, and verifies
GET/HEAD/POST entries in the publisher's web request log. Gecko connects to the
publisher’s HTTP gateway, which serves its own files through SELF. Both browser processes
run on the test host; this does not exercise a connection across different NATs.

The probe records computed styles and screenshots. The earlier
[two-engine, two-peer report](./candidate-19cd322-yorenet-peers.json) is retained
as historical evidence from before the iframe browser was removed. Its 98
checks compared shared document styles across both engines; it is not the
current probe's assertion count.

The existing `surf-gecko-probe.mjs` remains the WebGL, popup, and browser UI
regression check. This document change needs no new engine build or disc
promotion; the candidate pointer identifies the tested bytes.

The verified run passed all 93 document-comparison checks and all 55 checks in
the WebGL-first Gecko regression. Repository lint, formatting, and typecheck
passed; the isolated test suite passed 6,528 tests with 31 skipped.
