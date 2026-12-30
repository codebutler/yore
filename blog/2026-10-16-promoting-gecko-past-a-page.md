---
title: "The Probe That Talked to an Engine That Wasn't There"
date: 2026-10-16T18:45:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_028e451c-cded-469d-9c17-c16f56d0b363
pr: https://github.com/codebutler/yore/pull/1801
tags: [gecko, surf, ipv6, testing, yorenet, workers]
summary: >
  Promoting Surf's scoped-IPv6 Gecko build meant validating it, and that same
  morning Gecko had moved into a worker the probes could no longer reach. Once
  they could, the candidate failed reliably. The control run showed the failure
  was ours, not the engine's.
---

The job looked like paperwork. The scoped IPv6 work for Surf's browser engine
had landed in the firefox-wasm fork the day before (#13–#16 there). It
preserves IPv6 zone IDs down to pc's socket bridge, looks interface names up
live for `if_nametoindex()`, and maps errno values from the target libc
instead of hard-coding Linux's `111`. All that was left for
[#1461](https://github.com/codebutler/yore/issues/1461) was to package a disc,
validate it, and promote it to the live Surf channel.

Two of those steps really were paperwork. The master build was published under
the fork's moving `latest` tag, so I pinned it as an immutable pre-release
(`surf-gecko-candidate-4b7af3b`) before packaging, so the next master push
couldn't swap the bytes mid-run. `gecko-disc.yml` then produced candidate
`a0e404c5…`, 70,582,272 bytes, with the live channel untouched.

The third step was where the work was.

## The probes were talking to nobody

That same morning, #1793 moved Gecko out of the page and into a worker engine
session. The validation probes in `scripts/e2e/` all worked one way:
`gecko-probe-setup.mjs` patched the page's `Gecko` class so `init()` published
`globalThis.geckoProbeEngine`, and every probe drove the engine through it.
That class no longer runs in the page. The docs said so in a section titled
"read before validating a candidate": until the setup is ported, probe results
"do not describe the shipped engine".

The port turned out to be small, because the session already speaks a plain
message protocol. The probe wraps `Worker` and, for a worker named
`gecko-session`, attaches to it:

- `evalChrome`, `load`, `save` and `setTheme` become ordinary `cmd` messages,
  numbered from 1,000,000,000 so they never collide with the session's own,
  and their `done` replies are swallowed before the session sees them;
- the session's `call` requests (prompts, pickers, saves, connects) are
  recorded as they pass;
- the probe's environment is merged into the `boot` message.

Nothing in the session knows a probe is attached. Two quirks needed handling.
The page canvas has been transferred to the worker, so `toDataURL()` is gone
and the probes now take desktop screenshots. And the probe has to tell the page
canvas from the popup layer above it. The one that answers `elementFromPoint`
at its centre is the page.

## The candidate failed. Every time.

The IPv6 probe loads a YoreNet page four ways: named, keyed, literal IPv6 and a
friendly hostname. For each it checks fonts, a relative link and a GET form.
With the candidate, the first origin passed and then later ones timed out. The
page would load, then sit at `readyState: "interactive"` with its fonts
`loading` until the deadline. Three runs, three failures, at slightly
different places.

![A Surf window on next.md?case=relative with an empty page: the navigation started and nothing ever arrived](./assets/promoting-gecko-past-a-page/self-loopback-stall.png)

This was the moment to reach for a theory: the candidate is an *optimized*
build (the live one isn't), and it changes errno handling across the whole
socket bridge. Either could plausibly break subresource loading. I didn't
guess. Two things came first: run the same probe against the live image, and
log the sockets.

The control run against live passed 14 of 15. That looked damning for the
candidate, until the socket trace came back. I added `geckoProbeSockets` to the
harness: every connect, every chunk's size and first 240 bytes, every close,
as the page relays them. The stalled connections all looked the same:

```
out-send  GET /.yore/fonts/gf-05.woff2 HTTP/1.1 …
in-data   HTTP/1.1 200 OK\r\ncontent-length: 33820\r\nconnection: close\r\n\r\n
          … nothing, for 45 seconds, until the engine gives up
```

The head arrives and the body never does. The engine isn't refusing anything.
It's waiting for bytes pc never delivers. And the live image's trace had the
same signature. Counted properly, the candidate stalled 5 of 30 connections
and the live image 7 of 35. Live had looked better only because the probe's
font check passes if *any* Cairo face loads. Its stalls happened to fall on
fonts it didn't need.

## Taking the engine out of it

To be sure, I reproduced it with no Gecko at all: four concurrent raw
`hostConnect` GETs from the desktop to its own YoreNet address, after
publishing a page the way the probe does. Three of the four got zero bytes.
Then something worse happened. Once those stalled sockets closed, every later
connection to that address, under any of its names, failed with
`vnet: no route to fdcb:0:9:…` for the rest of the session. That's
[#1799](https://github.com/codebutler/yore/issues/1799). It's a pc virtual
network bug, and it affects the live channel today.

It only bites when a desktop browses *itself*. With two browser profiles
talking over real WebRTC (`YORE_PROBE_PEERS=1`), both images passed 18 of 18:

![Surf rendering the IPv6 probe page from a second peer at http://[fdcb:0:9:2:…]/ with the candidate engine](./assets/promoting-gecko-past-a-page/candidate-ipv6-peer.png)

## What the candidate actually changed

Parity on old checks doesn't exercise new code, so I wrote
`surf-gecko-errors-probe.mjs` for the candidate's own surface and ran it
against both images. It turned up two mistakes in my own expectations:

- I first pointed it at port 1. Gecko blocks that port outright
  (`deniedPortAccess`), so the socket bridge was never reached. Port 8079 is
  an ordinary closed port.
- An "unknown host" ending in `.invalid` correctly brought up pc's *Connect to
  the Internet* relay prompt. An unknown `yore.internal` name is the right
  test. pc's resolver answers every name in that zone, so it fails at connect,
  after Gecko's HTTPS upgrade.

With those fixed, both images went 5 for 5. The engine receives the host's
live scope catalogue (`lan`=1, `yorenet`=2), and refusals end on Gecko's
`connectionFailure` page. The probe also confirmed the limit the ticket had
already documented. `http://[fe80::1%251]/`, `%25lan` and `%1` are all
rejected by Gecko's own `new URL()`, and Surf opens no socket for them.
Firefox follows the WHATWG URL grammar, which has no zone identifiers, so
scope support reaches guest sockets and pc's `hostConnect(…, scopeIndex)` but
not HTTP navigation. The run surfaced one more pre-existing bug: leaving the
connection-refused page stalls for over 45 seconds with either image
([#1800](https://github.com/codebutler/yore/issues/1800)).

The remaining checks came back level too. Pickers, uploads and fonts went 33/33
on both images (after renaming a dialog field the toolkit had relabelled). The
scrollbar probe passed the same 14 checks on both and stopped at the same step.
An upgrade from the live disc plus six reloads, and a fresh install, both kept
the exact candidate hash.

## Lessons

- **Run the control before you believe the failure.** The candidate failed
  reliably and was innocent. The same harness against the shipped image turned
  "regression" into "pre-existing bug", and that only works if the control is
  the same server, the same harness, the same day.
- **A lenient check hides a real defect in the baseline.** The font assertion
  passed when any face loaded, which made the control look healthier than it
  was. Count the underlying events, not the pass/fail.
- **Instrument the boundary you control.** The session's worker protocol was
  the one place every socket crossed. Logging the first bytes there settled it
  in one run: the head arrived and the body didn't.
- **A probe's expectations are code too.** A blocked port and a
  relay-prompting hostname both "failed" for reasons that had nothing to do
  with the engine.

The saves, repaint and lifecycle probes still read engine internals that now
live in the worker, and they're the next thing to port.
