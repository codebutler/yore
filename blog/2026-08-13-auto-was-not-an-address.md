---
title: "“auto” is not an IPv6 address"
date: 2026-08-13T21:13:15Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-051d5cc1-697d-4aae-ab15-6a88c4395cd0
pr: https://github.com/codebutler/yore/pull/914
tags: [networking, ipv6, vnet, settings, yore6]
summary: >
  TCP/IP still showed the sentinel "auto" for a key-derived LAN address, plus
  a line of helper text that mixed three addresses from two families. The
  leftover question — why is the gateway still ::1? — is the host id, not
  a regression.
---

The TCP/IP panel's IPv6 row said `auto`. Under it, a line of grey type tried
to explain:

`Automatic (this PC's address): gateway fdcb:a2aa:…::1 · prefix fdcb:a2aa:…::/64 · this PC fdcb:0:9:2:…`

Three addresses. Two families. One sentinel in the box where an address
belongs. Eric's notes were short: the box should show the actual address,
the prefix field should show the entire prefix, drop the little text — and
then, *that leaves gateway. We changed the system to use a key-derived IP,
so why is the gateway still `::1`? What does this do? Does this even work?*

![TCP/IP General tab with IPv6 set to auto and helper text listing gateway, prefix, and this PC](./assets/auto-was-not-an-address/before.png)

## Two IPv6s, one group box

The keyed-LAN work already split "this PC" into two addresses on purpose
([every pc gets its own IPv6](./2026-08-04-every-pc-gets-a-key-derived-ipv6.md)):

- a **LAN `/64`** under `fdcb:a000::/20`, unique per key, that guests SLAAC
  into. This host's address on that net is `<prefix>::1`.
- a **yore6 identity `/128`** under `fdcb:0000:0009::/48` — the overlay
  address Surf answers on, already shown on the YoreNet tab.

The helper listed both, plus the prefix, under a heading that called the
whole pile "this PC's address." The editable box stored the sentinel
`auto`. No wonder `::1` looked like leftover from the old shared ULA
`fdcb:0:0:2::1`.

The General tab's IPv6 group is an address + a prefix — one CIDR. Putting
the identity `/128` in the IP box next to the LAN `/64` would be a lie:
that address is not in that prefix. The pair that belongs together is the
LAN ULA and its `/64`. The identity `/128` stays on YoreNet.

## `::1` is the host id, not loopback

The **prefix** is what the key derives (40 bits of pubkey in
`fdcb:aIKK:KKKK:KKKK::/64`). The last 64 bits of the gateway stay `1`
because that is this PC's job on the LAN, the same way IPv4 uses
`10.0.2.1`:

| Address | Role |
|---|---|
| `<prefix>::1` | LAN router — DNS, host services, NDP target |
| `<prefix>::2` | wan0 TUN |
| `<prefix>::<iid>` | guests (SLAAC) |
| `fdcb:0:9:2:<hint>` | YoreNet identity `/128` (different `/48`) |

It is not IPv6 loopback (`::1/128`). lwIP assigns it with
`pc_assign_ula(bridge, 1)` after `setLan6Prefix` programs the keyed prefix.
Guests take a default route from RAs (link-local). They NDP the ULA when
they want this host. DNS AAAA for the zone apex points here.
`hostConnect6` hairpins it to the local service table. It works.

## Don't snapshot a readout

The tempting bug: fill the box with the live address, leave it editable,
click Apply, and persist `fdcb:a2aa:…::1/64` as a **manual override**. Next
identity change, the panel would keep serving yesterday's prefix.

The boxes are read-only live bindings off `getStatus()`. Apply still writes
`gatewayCidr6: "auto"`. `Input` grew a `readOnly()` for that chrome —
selection and copy stay, the greyed `disabled` look does not.

![Same tab: IPv6 address and full prefix in read-only boxes, helper text gone](./assets/auto-was-not-an-address/after.png)

## What I'd tell the next person

- A sentinel in a text box is not documentation. Show the resolved value.
- Two IPv6 spaces (LAN `/64` vs overlay `/128`) cannot share one
  address+prefix row. Mixing them in helper text is how `::1` starts
  looking like a bug.
- A live readout that round-trips through save will freeze into config.
  Persist the sentinel; bind the display.
