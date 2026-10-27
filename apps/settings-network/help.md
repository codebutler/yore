# TCP/IP

Configure the desktop's self-contained virtual network — this machine is the
LAN router for attached guests (Linux, Machines / v86).

## Enabling the network

- The virtual network is enabled by default.
- Use the enable checkbox to turn the virtual network on or off.

## General

- Set this host's static IPv4 address and subnet mask.
- IPv6 is identity-derived: this host's LAN address (`<keyed-prefix>::1`) and
  the `/64` prefix guests SLAAC under. Both fields are read-only.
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
- **Attached ports** — the guest NICs currently on the LAN.

## YoreNet

What a guest can reach on this desktop. **Services** is one row per listener,
with the two addresses it answers on:

- **Gateway** — always present. The router's own address, e.g. `10.0.2.1:80`.
  Addressed by _location_: whatever this machine offers.
- **YoreNet** — present when the owning app is on YoreNet. A keyed address
  (`http://name-<key32>.<key32>.yore.internal/`,
  `irc://name-<key32>.<key32>.buzz.internal:6667`), addressed by _identity_.
  The 64-hex key is split across two labels because it cannot fit one 63-char
  DNS label. The name is display-only; the key identifies the machine — it is
  the same key shown as this desktop's npub in YoreNet settings — so the same
  address works from a peer's desktop. Bare hostnames without a key do not
  resolve.

A dash in the YoreNet column means that service is gateway-only — 9P and /Ctl
register a listener but declare no proxy, so they have no keyed address.
**Copy** takes the keyed address when there is one, else the gateway address.

- **This machine → Identity address (IPv6)** — this PC's keyed `/128`. Surf
  answers here with no DNS name involved at all.

## Internet

- A Wisp uplink carries off-LAN IPv4 and IPv6. It is on by default through
  the first demo relay; turn it off here and the desktop asks before the next
  guest reaches the Internet. Demo relays may only dial IPv4; a dual-stack
  self-hosted Wisp works with both.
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
