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

## HTTP addresses and the socket bridge

The HTTP proxy is implemented by `sdk/system/web/internal/proxy.ts`. Full
key-bearing names under `yore.internal` select a publisher, and IPv6 addresses
identify YoreNet nodes directly. The virtual TCP stack already supports both.
The shipped `616ead7` Gecko image can render those DNS names, but literal IPv6
navigation fails before the host transport receives a connection attempt.
Its WasmFS bridge accepts IPv6 sockets while decoding every destination as IPv4;
the embedding also retains an obsolete IPv6-disable preference from SOCKFS.
NSPR has a separate gate: the Emscripten build selects Linux platform code but
does not enable `_PR_INET6`, whose header detection requires glibc or Android.
Its IPv6-to-IPv4 emulation layer rejects real IPv6 destinations before calling
`connect()`. The wrapper patch enables native IPv6 while preserving the existing
synthetic DNS lookup path.

`scripts/e2e/surf-ipv6-probe.mjs` checks raw IPv6 HTTP first, then renders the
same publisher document through named, key-only, and literal IPv6 URLs. It
checks the original HTTP origin, publisher identity, Wren query output,
Markdown table, bundled fonts, relative navigation, and GET submission.

```sh
node scripts/e2e/surf-ipv6-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/ipv6-probe
YORE_PROBE_PEERS=1 node scripts/e2e/surf-ipv6-probe.mjs \
  http://127.0.0.1:8845 /tmp/candidate.json /tmp/ipv6-peer-probe
```

The second command publishes from an independent browser profile and confirms
the reader has no local fixture. Both modes skip connectivity preflight with
`mocknet=1`; the peer mode still uses actual relay discovery, WebRTC and virtual
TCP. No HTTP response is mocked. This is not a cross-NAT test. The optional
`GECKO_PROBE_ISO_URL` serves the exact hash-verified candidate from a local URL.

Short friendly HTTP hostnames are a separate known gap: name resolution reaches
the target IPv6 node, but the proxy does not select its page from that Host
header and returns the directory. This socket fix does not change proxy routing.

The shipped-image baseline passes 9 checks locally and 10 with an independent
publisher; both runs fail only literal IPv6 rendering. See the
[local report](./candidate-616ead7-ipv6.json) and
[two-peer report](./candidate-616ead7-ipv6-peers.json). Test identities and network
addresses are omitted from the published reports. These establish the regression
before rebuilding the engine; they are not candidate passes.

The first rebuilt candidate, `c1ce7fa`, fixes WasmFS but still fails the browser
case because of that NSPR gate. Its [report](./candidate-c1ce7fa-ipv6.json)
records the rejection; it must not be promoted. With native socket logging,
Gecko resolves the IPv6 literal and creates a socket, then returns NSPR error
`-5980` (`PR_NETWORK_UNREACHABLE_ERROR`) before the host transport is called.

To collect the same native trace during a probe, set
`GECKO_PROBE_MOZ_LOG=nsSocketTransport:5,nsHostResolver:5,nsHttp:3,timestamp,sync`.
The value is passed into the candidate engine's environment. Browser console
history is bounded, so capture it while the failing navigation is still active.
Raw console logs contain generated test identities and should stay local.

The wrapper now tests both the actual WasmFS syscalls and NSPR's blocking and
nonblocking socket APIs, compiling the pinned NSPR sources with their real
Emscripten `moz.build` definitions. The NSPR test reproduces error `-5980` without
the patch and passes IPv4, IPv6, mapped IPv4, loopback and DNS connections with
it. The corrected optimized candidate, `0d638b2`, passes all
[13 local checks](./candidate-0d638b2-ipv6.json) and
[14 independent-peer checks](./candidate-0d638b2-ipv6-peers.json).
Its [immutable pointer](./candidate-0d638b2.json) identifies the tested image:
`374b5b554b6e3dc1f438d059d7ca8f4772469dc20d378574efcacd7d54827cce`.

[Regression verification](./candidate-0d638b2-regressions.json) also passes
57 WebGL/browser/theme/upgrade checks, 33 picker/font checks, 30 YoreNet document
checks, and an external HTTPS page through Surf's ordinary Connect flow.
The complete IPv6 page was visually checked against the shipped image's blank
result. The live channel is unchanged; promotion is a separate operation.
