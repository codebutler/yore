---
title: "ifconfig for a computer with four imaginary interfaces"
date: 2026-08-04T15:20:14Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01JvfwCv8x3kkNtKwk6pVWji
tags: [terminal, shell, networking, vnet, yore6]
summary: >
  Adding `ifconfig` to the Yore Shell meant deciding what a pc's network
  interfaces even ARE — and the answer fell out of state the system already
  tracked: the vnet gateway, the Wisp uplink TUN, and the P2P identity.
---

# ifconfig for a computer with four imaginary interfaces

Eric asked for an `ifconfig` command in the Yore Shell — the pc's own shell,
not the Linux guest. Which raises a question a real ifconfig never has to
answer: what are this machine's interfaces? There's no NIC. There isn't even
a kernel routing table. But there IS real network state, spread across three
subsystems, and it turns out to map onto the classic BSD output almost
embarrassingly well.

## The interfaces were already there

The design work was archaeology, not invention. `vnet.getStatus()` already
reports the lwIP gateway (IPv4 CIDR, the identity-derived IPv6 LAN /64,
attached tap ports, DHCP leases) and the opt-in Wisp uplink — which the vnet
source has called the "wan0 TUN" all along, so that name was free. The net-fs
identity carries the machine key and hostname, and `yore6-addr` derives two
addresses from that key: the identity sink /128 and the keyed-LAN /64 whose
`::1` is the gateway. So the report writes itself:

- `lo0` — honest loopback: `classifyDest` really does make `127.0.0.1` mean
  "this pc".
- `lan0` — the lwIP gateway, with the real netmask math and port/lease counts.
- `wan0` — the uplink TUN's ULA, plus the endpoint and flow counts when a
  Wisp gateway is configured.
- `yore0` — the P2P identity: both yore6 addresses, `hostname`, `key` (the
  32-hex keyId you can hand straight to `ping`), and the live peer count.

The one deliberate omission: `yore0` has no `mtu` line. The P2P bridge
splices TCP streams, not packets — an MTU there would be a made-up number,
and the project rule about honest gaps applies to fake flavor text too.
Same reason `ifconfig` is strictly read-only: it reports the network, it
never brings it up.

## The plumbing was a groove, not a decision

`ping` (PR #832) had already cut the path for a command that no single wasm
applet could be: a JS command module with pure, bun-tested leaves and a
runner that dynamic-imports live state, registered in *both* shells — a
kernel builtin for the legacy JS shell, and the resolve-first seam in ash so
it works inside pipelines and `$()`. `ifconfig` is the same shape with one
refinement: the whole command below the gatherer is a pure function,
`renderIfconfig(snapshot, argv) → { stdout, stderr, status }`, so usage
errors, the interface filter, and every rendering branch are unit tests
rather than browser rituals.

![ifconfig output in the Yore Shell terminal showing lo0, lan0, wan0 and yore0 interfaces](./assets/yore-shell-ifconfig/ifconfig-ash.png)

One small verification stumble worth recording: headless element screenshots
of the terminal window kept timing out on "waiting for element to be
stable" — the window's idle animations never settle under SwiftShader. A
clipped page screenshot with `animations: "disabled"` is the reliable form.

## Lessons

- **When a command's output is "system state, formatted", make the formatter
  a pure function over a snapshot.** Twelve tests covered every branch
  before the browser ever opened; the browser run was confirmation, not
  discovery.
- **Steal names the codebase already uses.** `wan0` appeared in a dozen vnet
  comments before this command existed. Inventing `uplink0` would have made
  the docs and the output disagree.
- **An honest fake beats a fancy one.** Every line in the output is backed
  by real state — which is exactly why the missing MTU on `yore0` is a
  feature, not a gap.
