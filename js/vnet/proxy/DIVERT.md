# yore6 divert — how packets reach the proxy

## Classification

| Dest                             | Path                                                                   |
| -------------------------------- | ---------------------------------------------------------------------- |
| Guest LAN ULA `fdcb:0:0:2::/64`  | Bridge / on-LAN (unchanged)                                            |
| yore6 sink `fdcb:0000:0009::/48` | Off-LAN route → wan0 TUN → Slirp → **proxy dispatch** (never Wisp)     |
| Other off-LAN                    | wan0 TUN → Slirp → Wisp (when uplink enabled); RST/drop when sink-only |

lwIP’s `pc_ip6_route` already sends non–LAN-ULA IPv6 to `pc_wan0_netif` (the `/0` TUN). That includes the yore6 `/48`. Divert is therefore **in JS on the TUN path**, at `onTcpConnect`, before any Wisp `CONNECT`.

## Hook

`js/vnet/wan/wan.ts` (and sink-only mode without Wisp):

1. Guest SYN to a yore6 dest arrives on the TUN as raw IPv6.
2. `Slirp` runs the TCP state machine (`js/vnet/wan/slirp.ts`).
3. `onTcpConnect(conn, destIp, destPort)` → `tryHandleYore6Tcp(...)`.
4. If dest ∈ yore6 `/48`: accept, adapt to a byte duplex, `dispatchYore6Connection`.
5. Else: existing Wisp path (or close when uplink is off).

## Full key

The IPv6 embed is a **truncated** hint. The HTTP plugin recovers the **full** 32-hex key from the `Host` header (`name-<fullkey>.yore.internal` or `<fullkey>.pk.yore.internal`) and `matches()` it against the dest address before `webReq`.
