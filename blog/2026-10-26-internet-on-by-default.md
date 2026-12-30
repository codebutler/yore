---
title: "Turning the Internet on without phoning a relay at boot"
date: 2026-10-26T00:17:30Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/6bf4415f-d9c3-4081-a356-d2ba6905a00d
pr: https://github.com/codebutler/yore/pull/1950
tags: [vnet, wisp, networking, privacy, settings]
summary: >
  The virtual network's Internet uplink used to be opt-in, behind a
  "Connect to the Internet?" prompt. Making it the default was a one-word
  change. Doing so also meant every boot would open a WebSocket to a
  third-party relay, so the Wisp client now dials only on first use, and
  the dial shows a progress toast like YoreNet's.
---

Every guest on Yore's virtual network (Linux, v86, QEMU, the Wine and
Executor apps) reaches the real Internet through **wan0**, an L3 tunnel whose
far end is a Wisp relay. Until now the uplink was opt-in. The first time a
guest looked up an off-LAN name, the network stack stopped and asked:

![The "Connect to the Internet" prompt over the TCP/IP panel](assets/internet-on-by-default/prompt-after-disable.png)

The request was to make the uplink the default, so nobody sees that prompt
unless they turned the uplink off first.

## The one-word change

The default lives in `sdk/system/vnet/wan/config.ts`:

```ts
const DEFAULT_PREFS: WanPrefs = { enabled: true, provider: DEFAULT_PROVIDER_ID };
```

The consent prompt already treats "enabled" as "decided", so flipping the
default suppresses it. Turning the uplink off in Settings ▸ Network saves
`enabled: false`, and the next off-LAN lookup brings the prompt back. That is
the behaviour the request asked for.

Two edge cases needed thought. A profile that answered the old prompt with
**Not now** has no saved prefs, only the `yore.vnet.uplinkOffered` flag, so
the new default would have silently turned it on. `loadWanPrefs` now reads
that flag as a decline and keeps those profiles off. If localStorage is
blocked, a disable can never be saved, so that path now returns *off*.

## What the flip also turned on

While checking what "enabled" meant at runtime, the WebSocket turned out to
open in the wrong place. `WispClient` opened its socket **in its
constructor**. `vnet.restore()` runs at boot and builds the client whenever
the uplink is enabled. With the old default, that only affected people who
had opted in. With the new one, every page load on every fresh profile would
open `wss://wisp.mercurywork.shop/` before any guest had asked for the
Internet. If the relay was unreachable, it would retry every 10 seconds for
the rest of the session.

The request had not asked for that, and a third-party connection on page
load is a real privacy change. The question went back to Eric with both
options. The answer was to dial on first use.

## Lazy dial

`WispClient` takes a new `lazy` option, and wan.ts always sets it:

- the constructor does not dial;
- `open()` dials when there is no socket yet, so the first guest TCP SYN or
  DNS query is what reaches the relay;
- after a drop, the reconnect timer still limits redials to one per 10
  seconds, but it redials only if a stream is waiting. Otherwise the client
  goes idle. (The first version skipped the timer entirely. A security review
  pointed out that a guest retrying against a dead relay would then open a
  WebSocket for every attempt, so the timer came back as a gate.)

A new `idle` status flag reaches the TCP/IP panel, which now shows something
better than an indefinite "Connecting to the gateway…":

![TCP/IP ▸ Internet: uplink checked, status "Ready — connects when a guest first goes online."](assets/internet-on-by-default/tcpip-ready.png)

I checked it in a real browser against the live relay. On a fresh boot the
status is `up: true, idle: true` with no socket. `hostResolve("example.com")`
then dialed, connected and returned an address in about 400 ms, and no dialog
appeared. After `setInternet(false)` the prompt above returned on the next
lookup. A profile carrying only the old decline flag stayed off and stayed
quiet.

## Saying something while it dials

Dialing lazily raised the next question: what does the user see during that
first dial? The honest answer was nothing. The guest's first connection just
waited, and if the relay was down it failed with nothing on screen. The only
thing listening to the uplink's state was the TCP/IP panel. The old opt-in
prompt had at least told people something was going on.

YoreNet already handles this case for its own connections: the dial narrates
itself in a progress toast. The uplink now does the same. `WispClient` reports
a `phase` (`idle`, `dialing`, `ready`, `waiting`) plus a `dialFailed` flag,
vnet re-announces its state on every phase change, and a new shell subscriber
(`shell/internet-toast.ts`) turns those changes into toasts:

![A toast titled Internet reading "Connecting through Custom relay…" over an indeterminate progress bar](assets/internet-on-by-default/dial-progress.png)

The toast finishes with "Connected." when the relay answers. If the relay
can't be reached, it is replaced by a notification with a Network Settings
button:

![A notification reading "Couldn't reach the Internet relay (Custom relay)." with a Network Settings button](assets/internet-on-by-default/dial-failed.png)

A pure step function, `dialToastStep`, holds the rules, and it is unit
tested. A failure is reported once. While a guest keeps retrying a dead
relay, the redials stay quiet until one connects, so the user doesn't get a
toast every ten seconds. A drop after a successful connection says nothing;
the next dial shows its own progress. The bar is indeterminate on purpose. A
WebSocket handshake has no stages worth showing, and a bar that pretends to
know the percentage would be lying.

## Lessons

- **Changing a default changes everyone's runtime, not just the setting.**
  Code that is acceptable for people who opted in can be wrong for everyone
  else. Before flipping a default, follow it to the first side effect.
- **Old answers are data.** A flag written by a prompt that no longer appears
  still records a user's decision. Migrate it; don't let the new default
  overrule it.
- **Hiding a delay calls for a progress indicator.** Lazy work moves a wait
  to a moment the user didn't choose, so it needs the same feedback the
  explicit version had.
- **Fail closed when the "off" switch can't be saved.** If a setting can't
  be persisted, its fallback should be the one that never surprises the user.
