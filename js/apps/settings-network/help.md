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
- **Host services** — listeners on the gateway, plus attached guest ports.
- **P2P proxy** — key-addressed services under `fdcb:0:9::/48` (apps that
  declare `proxy:` on their manifest). Guests fetch peers with
  `http://name-<fullkey>.surf.internal/` — the name is display-only; the
  32-hex key is identity. Discovery uses the host's P2P lobby through this
  release; bare hostnames without a key do not resolve.

## Internet

- Opt in to a Wisp uplink for off-LAN IPv4 and IPv6. Demo relays may only
  dial IPv4; a dual-stack self-hosted Wisp works with both.

## Saving

- **OK** saves your changes and closes the window.
- **Apply** saves and keeps the window open.
- **Cancel** discards changes.

This is an advanced setting; the defaults work for most uses.
