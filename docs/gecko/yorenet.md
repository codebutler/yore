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
YoreUI native-control styles in `sdk/platform/vendors/gecko-web-theme.ts`.
The reader's current accent and light/dark preference update existing controls
without reloading the document. Gecko installs user-agent styles, so authored
declarations take precedence.

The gateway reserves `/.yore/fonts.css` and `/.yore/fonts/<basename>` for bundled
application fonts. This route never exposes the reader's VFS.

Published pages can run client JavaScript inside Gecko. The gateway applies
`allow-same-origin allow-forms allow-scripts` sandbox permissions and CSP that
disallows objects and base URL changes. Wren runs only on the publisher.

## Files opened as pages

The gateway serves `file://` addresses at two hosts. The user's own site (the
folder Spin edits and its published copy) is alone at `site.<zone>`: its pages
share that origin, and a script in one reads the site and no other file. Every
other file is at `local.<zone>` and has an origin of its own. It is answered with
`LOCAL_PAGE_CSP`, a sandbox that allows scripts, forms, dialogs, new windows and
downloads but not `allow-same-origin`. A PDF is the exception: an engine shows
it in its own viewer or, as this build does, offers to save it.

Surf asks for every file at `local.`. Each host sends a request for what belongs to
the other there, so links, pictures, styles and scripts lead from one to the
other, with the query as it was written. A page of the site shows a file outside of
it and cannot read it. `site.` says nothing of that file; that it is there the page
can tell, since it can show it.

A Yore alias in the site leads to where the file is, so to `local.` when that is
outside. On a disk of real files a symbolic link in the site is part of the site,
as with other web servers.

For a page at `local.`:

- Its pictures, styles and scripts load, and its links open other local pages.
  A page it opens in a new window has its own rights, not this one's.
- What its scripts and forms send to the gateway has the Origin `null` and is
  refused (`answersLocalRequest`). Yore's bundled fonts are the exception.
- As in a page opened from disk in other browsers, module scripts, workers from
  a file, `fetch` of a file, web fonts beside the page and `localStorage` do not
  work, and a frame does not steer the one next to it. A page that needs them
  belongs in the site folder.
- A POST must say where it is from: with an Origin, or in an old browser with a
  Referer of the gateway's own.

## What the gateway answers

- **Hosts:** an address, a computer's name (one label), a name in one of Yore's
  zones, and the user's own DNS records. Any other Host gets an empty 421, and a
  key in a name counts only in a zone of Yore's.
- **Names:** addresses, Yore's zones and the user's records answer before any
  neighbor's computer name, for this computer and its guests alike
  (`answerOwnName`). An Internet name whose address is in one of Yore's own
  networks has no address (`inOwnNetworks`).
- **Computer names:** a neighbor is shown under a safe form of the name it
  announces (`ComputerNames`): dots, colons and slashes become dashes, and a
  number, a key or a name of Yore's gets the start of the computer's key behind
  it, after a mark (`·`) that no announced name keeps. The first computer to
  announce a name keeps it until it has been gone for a day; another that wants it
  gets the same ending. Names come only from computers that have proven their key in
  file sharing's lobby ([peer proofs](../yorenet-peer-proof.md)); one that has not
  is listed with the start of its key and leads nowhere.
- **Sites:** the site lobby lists sites; its announcements are not signed. A site
  has its computer's name there when the peer of that id has proven the site's key
  in file sharing's lobby, and otherwise reads "Unverified" with the start of its
  key, to which no name leads. This is a label: nothing is sent to a site because
  it is listed. A page or a form goes to the key's own room, to the peer there that
  proves the key on its connection. When somebody there only says so, the page
  tells the reader that the site's computer needs a newer Yore, or did not prove
  that the site is its own.
- **App links** (`/.yore/open/`): only for a page the tab goes to, never for what
  a page shows, frames or fetches (`isPageNavigation`). Engines send no
  `Sec-Fetch-*` to plain http addresses, so the gateway reads the other marks of a
  navigation, and the page has to be one of the site itself. Old browsers in
  guests send no such mark, and their app links do nothing. A link that holds
  another one (`#link=`) is refused.
- **Forms:** a form is signed as the user. Within a site it is sent; to another
  site only after a question; from the Internet, or from a page that does not say
  where it is, never (`mayPost`).
- **Questions** (`askForSite`): a script that goes to an app link looks the same as
  a press, so the user is always asked. The question names the site and the start
  of its key, the app or the other site, and the whole address; one too long to be
  shown is refused. Enter and Escape answer Cancel, and the button that agrees is
  greyed until the question has been in front for a second (`agree` of
  `messageDialog`, for any question the user's own act did not open). One question
  is open at a time, and a site that was refused does not ask again for five
  minutes.
- **Errors** are plain text in the gateway's own words: the error of a page may be
  another computer's (`PAGE_ERRORS`).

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
HEAD mutation avoidance, client JavaScript, native dropdown selection, authored
HTML/CSS, and live accent changes preserving text selection.

Set `YORE_PROBE_PEERS=1` to run the same checks with an independent publisher
browser. This mode uses real network probes and relay discovery, checks that the
two identities differ and the reader has no local fixture, and verifies
GET/HEAD/POST entries in the publisher's web request log. Gecko connects to the
reader's own HTTP gateway, which asks the publisher over YoreNet. Both browser processes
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

A gateway takes forms (POST) and the reserved link and form addresses only from
its own computer and that computer's guests: it looks sites up and signs what it
sends on as its user. A neighbor's direct request for one gets 403.

Surf therefore visits every YoreNet site through the visitor's own gateway,
which fetches the page over YoreNet, takes its links and signs its forms as the
visitor. A form sent from a page of the Internet, or with no Origin, is refused.

`scripts/e2e/surf-local-pages-probe.mjs BASE OUT_DIR` checks both kinds of page in
one browser with the shipped disc: what each shows and is refused, links,
forms at a local address and at a YoreNet one, saves, and a PDF.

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
the reader has no local fixture. By default both modes skip connectivity preflight with
`mocknet=1`; the peer mode starts a relay on this computer and uses real WebRTC and virtual
TCP. Set `YORE_PROBE_PREFLIGHT=1` to exercise the ordinary connectivity probes
and assert that probe-room cleanup finishes before application rooms join. No HTTP response is mocked. This is not a cross-NAT test. The optional
`GECKO_PROBE_ISO_URL` serves the exact hash-verified candidate from a local URL.

Friendly HTTP names now select a publisher from the live server roster. The
proxy checks that its full key matches the destination YoreNet IPv6 address;
an unknown or mismatched name still gets the directory. The IPv4 gateway
accepts a unique roster name and refuses ambiguous names. Key-bearing hosts
never fall back to friendly-name routing after an identity mismatch.

The same probe exercises friendly names, both full-key DNS forms, and literal
IPv6 with font loads, relative links, and GET forms. The normal-preflight
pair passed [all 20 checks](./host-followups.json) using the live `0d638b2` engine. The baseline passed
its 13 existing checks but displayed the directory for the friendly name.
The host fix requires no engine rebuild.

YoreNet now awaits the probe room's asynchronous `leave()` before declaring
the network online. Otherwise application rooms inherit the probe's relay
selection and its offer pool without TURN configuration. Opt-in diagnostics
at `localStorage["yore.network.discoveryDebug"] = "1"` log probe cleanup,
state transitions, room joins, relay states, and peer events. Expect
`relay-probe-left` before `room-join`. Logs contain peer identifiers and
should be reviewed before sharing.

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
result. [Promotion run 37404820184](https://github.com/codebutler/yore/actions/runs/37404820184)
published this verified image on 2026-10-06 UTC. A fresh profile installed its
exact hash through the normal installer and rendered the literal-IPv6 page.
