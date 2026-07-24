# TCP/IP

Configure the desktop's self-contained virtual network — the same kind of
settings you'd find in a real operating system's TCP/IP control panel.

## Enabling the network

- The virtual network is enabled by default.
- Use the enable checkbox to turn the virtual network on or off.
- The badge shows whether it's currently Online or Offline.

## General

- Set the IPv4 address and subnet for this machine.
- IPv6 uses a fixed ULA (`fdcb:0:0:2::/64`) that mirrors the IPv4 last octet
  (`10.0.2.1` → `fdcb:0:0:2::1`). Guests get addresses via SLAAC from Router
  Advertisements — the panel shows the live gateway address and prefix.
- Set the DNS servers used to resolve names.

## DHCP

- Configure the DHCP server's address range.
- Manage DNS records.
- Check the current status of the DHCP service.

## Internet

- Opt in to a Wisp uplink for off-LAN IPv4 and IPv6. Demo relays may only
  dial IPv4; a dual-stack self-hosted Wisp works with both.

## Saving

- **OK** saves your changes and closes the window.
- **Apply** saves and keeps the window open.
- **Cancel** discards changes.

This is an advanced setting; the defaults work for most uses.
