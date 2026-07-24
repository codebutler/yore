# TCP/IP

Configure the desktop's self-contained virtual network — this machine is the
LAN router for attached guests (Linux, Machines / v86).

## Enabling the network

- The virtual network is enabled by default.
- Use the enable checkbox to turn the virtual network on or off.

## General

- Set this host's static IPv4 address and subnet mask.
- Set this host's static IPv6 ULA and prefix length (must be `/64` for SLAAC).
- **Enable Router Advertisements** — when on, the bridge emits ICMPv6 RAs so
  guests can SLAAC under the prefix and install a default route via this
  gateway.
- Set the DNS servers used to resolve names.

## DHCP

- **Enable DHCP Server** — when on, guests can obtain IPv4 leases from this
  host (option 3/6/54 point at the gateway).
- Configure the DHCP address range and DNS records.
- Check attached ports, host services, and current leases.

## Internet

- Opt in to a Wisp uplink for off-LAN IPv4 and IPv6. Demo relays may only
  dial IPv4; a dual-stack self-hosted Wisp works with both.

## Saving

- **OK** saves your changes and closes the window.
- **Apply** saves and keeps the window open.
- **Cancel** discards changes.

This is an advanced setting; the defaults work for most uses.
