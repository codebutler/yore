# TCP/IP

Configure the desktop's self-contained virtual network — this machine is the
LAN router for attached guests (Linux, Machines / v86).

## Enabling the network

- The virtual network is enabled by default.
- Use the enable checkbox to turn the virtual network on or off.

## General

- Set this host's static IPv4 address and subnet mask.
- Set this host's static IPv6 ULA and prefix length (must be `/64` for SLAAC).
- Set the DNS servers used to resolve names.

## LAN

Guest addressing and what this router offers on the LAN:

- **DHCP server** — enable the server, set the IPv4 lease range, and see
  current leases (option 3/6/54 point at the gateway).
- **Router Advertisements** — when on, the bridge emits ICMPv6 RAs so guests
  can SLAAC under the IPv6 prefix and install a default route via this gateway.
- **DNS records** — local A records (default `gateway.internal`); unknown
  names forward over the uplink when it's up. Prefer `.internal` (IANA
  private-use) over `.local` (mDNS).

## YoreNet

What a guest can reach on this desktop:

- **Host services** — listeners on the gateway, plus attached guest ports.
- **YoreNet proxy** — this node's guest URL (`http://name-<fullkey>.yore.internal/`)
  with a Copy button. Paste it into a guest browser (Linux, Machines) to open
  this desktop's Surf site. The name is display-only; the 32-hex key is
  identity. Bare hostnames without a key do not resolve.
- **Identity address (IPv6)** — the same site at this PC's keyed `/128`, with
  no DNS name involved.
- **Buzz IRC / AIM** — the gateway addresses a guest IRC or classic OSCAR
  client dials to reach Buzz.

## Internet

- Opt in to a Wisp uplink for off-LAN IPv4 and IPv6. Demo relays may only
  dial IPv4; a dual-stack self-hosted Wisp works with both.
- **Provider** — two public demo relays, Puter (paste an API token), or
  **Custom relay**: your own gateway. Pick that and enter its WebSocket URL
  (`wss://relay.example.com/`; an `https://` address is upgraded for you) plus
  the Wisp protocol version — v1 unless your relay negotiates the v2
  INFO/PROTOEXT handshake. The URL is kept even while another provider is
  selected, so switching back doesn't lose it.

## Saving

- **OK** saves your changes and closes the window.
- **Apply** saves and keeps the window open.
- **Cancel** discards changes.

This is an advanced setting; the defaults work for most uses.
