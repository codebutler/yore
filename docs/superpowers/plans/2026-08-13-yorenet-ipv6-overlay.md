# YoreNet IPv6 mesh — tcpip.js routes over a packet TUN

**Status:** implemented and verified (2026-08-14)
**Date:** 2026-08-13
**Origin:** [PR #915](https://github.com/codebutler/pc/pull/915)
**Supersedes (transport only):** the TCP splice and `GC_PING` portions of
[Keyed host address + LAN prefix](./2026-08-04-keyed-host-address-lan-prefix.md).
The address layout in `js/vnet/yore6-addr.ts` remains frozen.

## Outcome

Every PC that is online on YoreNet is a node on one IPv6 packet mesh. Coming
online is the only setup. From Alice, all of these reach Bob over raw IPv6:

```text
ping bob
ping fdcb:0:9:2:…          # Bob's identity /128
ping fdcb:a2bb:…::1        # Bob's LAN-side node address
```

ICMPv6, UDP, and TCP use the same packet path. Host applications and guests use
the same tcpip.js/lwIP stack. There is no protocol-specific overlay splice, no
fake ping, and no routing decision based on an interface name.

This is “Tailscale-style” in product and dataplane shape: the node address is
always reachable to the online roster, while guest subnets are separately
advertised and remain opt-in. YoreNet continues to provide the authenticated
peer transport; this plan does not introduce WireGuard or claim wire
compatibility with Tailscale.

## The important architectural correction

tcpip.js already embeds lwIP, which supplies the OS-like pieces we need:

- IPv4/IPv6 input and forwarding between network interfaces.
- Local-address delivery.
- ICMP, UDP, and TCP state machines, checksums, retransmission, and timers.
- L3 TUN streams and the L2 bridge used by guests.
- TCP listeners/connections, UDP sockets, and ping sessions.

We must not build a second network stack in application TypeScript. In
particular, pc must not grow its own parallel forwarding table, ICMP codec, UDP
demultiplexer, or TCP path beside lwIP.

The vendored tcpip.js build is not sufficient as-is:

- Upstream tcpip.js 0.4.0 exposes only IPv4 interface addresses and IPv4 host
  arguments in its JS/Wasm ABI.
- Our IPv6 patch enables lwIP IPv6 and forwarding, but
  `LWIP_HOOK_IP6_ROUTE` currently special-cases one stored TUN as `wan0` and
  treats everything outside the local `/64` as that uplink.
- tcpip.js exposes no configurable forwarding table, interface MTU, or generic
  address management API.

This plan fixes those gaps in the tcpip.js shim and bindings. The YoreNet mesh
then becomes an ordinary TUN next hop selected by lwIP's forwarding table.

## Locked product decisions

1. The overlay carries raw IPv6 packets, not per-protocol messages or streams.
2. The identity `/128` is the node address and is reachable whenever its owner
   is online on YoreNet.
3. `<keyed LAN prefix>::1` is also the node. It remains the guests' LAN router
   address and is reachable from remote nodes.
4. Guest `/64` inbound remains opt-in. Guest-initiated traffic and its return
   traffic are always allowed.
5. The overlay transport is active whenever YoreNet is online, independently
   of file sharing, `/Neighbors`, and VM reachability settings.
6. The receiver verifies the full sender key against every source address.
   Embedded key bits are hints, never authentication; ambiguity fails closed.
7. The Yore identity `/48` and keyed-LAN `/20` routes remain installed while
   the overlay is offline. Packets are consumed and dropped; they never fall
   through to clearnet.
8. `ping` uses real ICMPv6. `GC_PING` is removed.
9. The online roster is the node ACL in v1. There is no per-peer node toggle.
10. Address layouts remain frozen. `::1` stays the LAN-side node address.
11. A default gateway is an ordinary `/0` route, not a separate service or
    fallback branch.
12. Routes target interface handles. Interface names are presentation only.
    The displayed `wan0` label may remain in Settings and `ifconfig`, but it is
    not a routing identity, API value, service name, or policy discriminator.

## Non-goals

- IPv4 overlay addresses.
- Transit routing from Alice through Bob to Carol.
- Clearnet IPv6 tunneled through another YoreNet node.
- Per-peer ACLs in v1.
- IPv6 fragmentation inside the YoreNet transport.
- Replacing tcpip.js/lwIP with a new TypeScript network stack.
- Renaming the user-visible Wisp adapter label in this change.

## Network model

```text
host TCP/UDP/ICMP APIs ─┐
                       ├──► tcpip.js / lwIP ── longest-prefix route ──► TUN
guest TAPs ─► bridge ──┘             │                              │
                                     │                              ├─ YoreNet TUN
                                     │                              └─ Wisp TUN (/0)
                                     └── local delivery / LAN bridge
```

There is one forwarding information base (FIB). Connected routes, explicit
YoreNet routes, and default routes all participate in the same lookup:

1. Longest destination prefix wins.
2. For equal prefixes, the lowest metric wins.
3. Equal prefix/metric routes use insertion order. An exact duplicate on the
   same interface is rejected.
4. A selected route consumes the packet. A send failure does not trigger a
   lookup of a less-specific route.
5. Removing an interface atomically removes routes that target it.

The default gateway is represented exactly like a real route:

```text
0.0.0.0/0  → Wisp TUN, when IPv4 clearnet is enabled
::/0       → Wisp TUN, when IPv6 clearnet is supported and enabled
```

When clearnet is disabled, those routes do not exist. lwIP returns `ERR_RTE`
for unmatched host traffic and drops unmatched forwarded traffic.

## tcpip.js extension

The implementation lives in the downstream
[`codebutler/tcpip.js`](https://github.com/codebutler/tcpip.js) fork. The
original `chipmk/tcpip.js` repository is read-only provenance: never
open an issue, pull request, discussion, review, comment, or any other upstream
communication. Changes go directly to the downstream fork, and pc's
`vendor/tcpip/` rebuild pipeline pins an exact fork commit. Do not hand-edit
`tcpip.mjs` or the Wasm binary.

### Interface addresses and MTU

Extend every network interface with address and MTU operations:

```ts
type IpCidr = string;

interface NetworkInterface {
  readonly type: "loopback" | "tun" | "tap" | "bridge";
  readonly addresses: readonly IpCidr[];
  readonly mtu: number;
  addAddress(cidr: IpCidr): Promise<void>;
  removeAddress(cidr: IpCidr): Promise<void>;
  setMtu(mtu: number): Promise<void>;
}
```

- Parsing accepts canonical IPv4 and IPv6 CIDRs.
- Adding an address makes it a local lwIP address and installs its connected
  route.
- Removing an address removes only that address and connected route.
- The overlay TUN MTU is 1280, the IPv6 minimum.
- The Wisp TUN retains the MTU required by its adapter.
- The identity `/128` is assigned to the YoreNet TUN.
- The keyed LAN `::1/64` remains assigned to the bridge.

The existing `setLan6Prefix()` compatibility helper can remain temporarily,
but the final pc call site uses generic address assignment. Any legacy helper
whose only purpose was the hard-coded IPv6 route is removed.

### Forwarding table

Expose route management on the stack:

```ts
interface RouteSpec {
  destination: IpCidr;        // `/0` is valid
  via: NetworkInterface;      // object/handle, never a name
  metric?: number;            // default 0; lower wins
}

interface RouteSnapshot {
  family: 4 | 6;
  destination: IpCidr;
  via: NetworkInterface;
  metric: number;
  source: "connected" | "static";
}

interface RouteHandle {
  dispose(): void;
}

stack.routes.add(spec: RouteSpec): RouteHandle;
stack.routes.list(): readonly RouteSnapshot[];
stack.routes.lookup(address: string): RouteSnapshot | null;
```

The Wasm shim stores routes per `NetworkStack` instance and implements
`LWIP_HOOK_IP4_ROUTE_SRC` and `LWIP_HOOK_IP6_ROUTE` with the same generic
longest-prefix lookup. There is no `pc_wan0_netif`, uplink singleton, YoreNet
prefix, Wisp prefix, or application-specific rule in the shim.

Connected/local behavior remains lwIP behavior. pc adds only static routes:

| Destination | Interface | Lifetime |
| --- | --- | --- |
| configured local IPv4 LAN | bridge | connected |
| own keyed IPv6 `/64` | bridge | connected |
| own identity `/128` | YoreNet TUN | connected/local |
| `fdcb:0000:0009::/48` | YoreNet TUN | virtual stack lifetime |
| `fdcb:a000::/20` | YoreNet TUN | virtual stack lifetime |
| `0.0.0.0/0` | Wisp TUN | Wisp adapter lifetime |
| `::/0` | Wisp TUN | only when supported by that adapter |

The more-specific own `/128` and `/64` behavior therefore wins over the broad
overlay routes without an application-level self special case.

### Dual-stack transport APIs

Make the existing tcpip.js host APIs accept and return IPv4 or IPv6:

- `stack.tcp.connect()` and `stack.tcp.listen()`.
- `stack.udp.open()` and UDP datagram endpoints.
- `stack.ping.createSession()` using ICMPv4 or ICMPv6 as appropriate.
- DNS AAAA resolution in the embedded resolver.
- TCP/UDP connection metadata containing local and remote address/port.

The JS bindings serialize a tagged `ip_addr_t`; the Wasm exports no longer
assume a four-byte address. Existing IPv4 behavior and API calls remain
compatible.

This is what lets `hostConnect`, `hostUdpConnect`, and `ping` call one stack API
for LAN, overlay, and clearnet destinations. They do not classify an address as
`overlay`, `default`, or `wisp`; lwIP selects the route.

### Route and socket error behavior

- No matching route: typed `ENETUNREACH`/`ERR_RTE` equivalent.
- Selected interface down or peer offline: timeout/drop; never route fallback.
- UDP payload larger than the effective IPv6 MTU: typed `EMSGSIZE` equivalent.
- TCP derives an MSS that fits the 1280-byte overlay MTU.
- Incoming Packet Too Big may update PMTU; originating ICMPv6 errors is useful
  but is not a completion blocker for v1.

## YoreNet packet interface

### Wire

- Trystero action: `nfs6` in the existing `yore-netfs` room.
- Payload: one binary raw IPv6 packet, with no Ethernet header and no base64.
- No optional version byte in v1: the first nibble is always the IPv6 version.
- Maximum packet size: 1280 bytes. Oversized inbound packets are dropped.
- One action message carries one packet. Trystero owns transport backpressure.

### Outbound

The YoreNet service continuously reads the overlay TUN:

1. Parse only enough IPv6 to validate length and obtain source/destination.
2. Verify the source is this node's identity, `::1`, or under this node's keyed
   `/64`. This prevents a local guest from spoofing another node.
3. Identity destination: decode the key hint, then verify the full roster key.
4. Keyed-LAN destination: resolve the owning roster entry; a 40-bit collision
   or ambiguity drops the packet.
5. Send the unchanged packet to the resolved Trystero peer.
6. Unknown/offline destination drops. The route remains installed, so it
   cannot escape through Wisp.

Self-addressed node traffic is delivered by lwIP because the addresses are
local; it never appears on the YoreNet TUN.

### Inbound

For every `nfs6` packet from a peer:

1. Require binary data, IPv6, a valid payload length, and at most 1280 bytes.
2. Verify source ownership against the sender's full public key:
   - sender identity `/128`, or
   - sender keyed LAN `/64` for guest/`::1` traffic.
3. Require the destination to be our identity `/128` or under our keyed `/64`.
   Anything else is transit and is dropped.
4. Apply the guest firewall described below when the destination is a guest.
5. Write the unchanged packet to the YoreNet TUN.

lwIP then makes the normal decision: local ICMP/TCP/UDP delivery for identity
or `::1`, or forwarding through the bridge to a guest. Replies return through
the same FIB and overlay TUN. There is no reply-specific hairpin code.

## Guest firewall and return traffic

Guest exposure is the one policy layer outside routing. It is a packet filter,
not a next-hop decision.

The filter observes guest-originated packets leaving the YoreNet TUN and keeps
a bounded return-flow table:

- ICMPv6 echo: source/destination plus identifier, through reply or timeout.
- UDP: reverse 5-tuple with an idle timeout.
- TCP: reverse 5-tuple with SYN/established/FIN/RST state and an idle timeout.

Inbound packets to a guest are accepted when either:

1. They match a tracked return flow initiated by that guest; or
2. The VM's “Reachable from network” policy permits unsolicited inbound.

For unsolicited inbound, default remains off. When enabled, ICMPv6 is allowed
and the numeric port allowlist applies to both TCP and UDP destination ports;
an empty list means all transport ports. The Machines UI and persisted policy
documentation are updated from “TCP ports” to “TCP/UDP ports.”

The flow table is capped, expires entries, and is cleared on stack teardown,
identity change, and YoreNet logout. It is covered by exhaustion and stale-flow
tests.

## Name resolution and host APIs

Name resolution remains separate from routing, as on a real system:

1. Local VM/service names and YoreNet roster names resolve locally.
2. Other names use the configured DNS resolver through the tcpip.js stack.
3. The DNS packet follows the FIB like any other packet; no resolver opens a
   Wisp stream directly.
4. After resolution, TCP/UDP/ping call the dual-stack tcpip.js API. There is no
   destination-kind switch in `host-socket.ts`.

A hostname/key ID resolves to the identity `/128`. Literal identity, `::1`, and
guest addresses remain literal. Unknown/offline overlay destinations time out
or report unreachable without touching clearnet.

## Transport lifetime

- `js/net-fs/bootstrap.ts` holds lobby reason `"overlay"` whenever YoreNet
  state is `online`.
- The YoreNet TUN and `/48` + `/20` routes exist for the virtual stack's entire
  lifetime, including while the lobby is joining or offline.
- Offline overlay output is drained and dropped to avoid unbounded buffering.
- The Wisp adapter independently creates its TUN and installs/removes its `/0`
  route. It knows nothing about YoreNet prefixes or protocols.
- File-sharing authorization continues to gate only file requests.

## Migration plan

### O0 — Freeze this unified plan

- [x] Merge the routing and overlay work into this document only.
- [x] Treat tcpip.js/lwIP as the only IP stack and FIB.
- [x] Preserve the frozen Yore address layout and v1 exposure decisions.

### O1 — Generalize tcpip.js

- [x] Create/use the `codebutler/tcpip.js` downstream fork and make it
      the source of record. Never contact or post anything to the original
      upstream project.
- [x] Port the existing local Wasm/JS patch series into reviewed, logical fork
      commits, preserving its regression tests before deleting the local patch
      stack.
- [x] Implement generic IPv4/IPv6 interface addresses, MTU, routes, and route
      inspection in the fork.
- [x] Replace `pc_wan0_netif` and the local-prefix/default IPv6 hook with the
      generic longest-prefix FIB hooks.
- [x] Represent default gateways solely as `/0` routes.
- [x] Extend TCP, UDP, ping, and DNS bindings to tagged IPv4/IPv6 addresses.
- [x] Expose TCP/UDP local and remote endpoint metadata.
- [x] Pin the fork commit in the vendor scripts and rebuild
      `vendor/tcpip.wasm` and `vendor/tcpip/tcpip.mjs` from that exact source.
- [x] Add real-stack tests for longest prefix, metrics, connected routes,
      route removal, default-route absence, IPv6 TCP/UDP/ICMP, and MTU/MSS.

### O2 — Attach the YoreNet TUN

- [x] Create one 1280-byte-MTU TUN owned by the YoreNet service.
- [x] Assign the identity `/128` to it and retain the bridge's keyed `::1/64`.
- [x] Install `/48` and `/20` routes for the full virtual-stack lifetime.
- [x] Add binary Trystero action `nfs6` in the existing room.
- [x] Hold lobby reason `"overlay"` whenever YoreNet is online.
- [x] Glue two browser tcpip.js stacks/TUNs and exchange unchanged packets.

### O3 — Secure packet forwarding

- [x] Implement outbound peer resolution and local-source anti-spoofing.
- [x] Implement inbound full-key source verification and no-transit checks.
- [x] Fail closed on keyed-prefix ambiguity and unknown/offline peers.
- [x] Implement bounded ICMP/UDP/TCP return-flow tracking.
- [x] Enforce opt-in guest unsolicited-inbound policy before TUN injection.
- [x] Add `yore.vnet.overlayDebug=1` lifecycle, route, resolve, and drop logs.

### O4 — Real ICMPv6 acceptance

- [x] Route `ping` through `stack.ping.createSession()` for IPv4 and IPv6.
- [x] Remove the overlay `GC_PING` branch and the `p2p` output label.
- [x] Verify peer hostname, key ID, identity literal, and `<prefix>::1`.
- [x] Verify self ping locally with YoreNet transport offline.
- [x] Verify a guest can ping a remote node and receive the real reply.
- [x] Add the two-context Playwright acceptance harness before proceeding.

### O5 — UDP

- [x] Route `hostUdpConnect` through the dual-stack tcpip.js UDP API.
- [x] Verify host-to-node UDP request/reply on identity and `::1`.
- [x] Verify guest-to-node UDP and return-flow policy.
- [x] Verify opted-in guest unsolicited UDP and port filtering.
- [x] Add a tiny UDP echo fixture to unit and two-context browser tests.

### O6 — TCP

- [x] Route `hostConnect` through dual-stack `stack.tcp.connect()`.
- [x] Serve node TCP listeners through lwIP on identity and `::1`.
- [x] Adapt the existing service/plugin registry to accepted tcpip.js
      connections using generic endpoint metadata.
- [x] Verify Wine, Executor, shell/curl, and guest TCP reach node services.
- [x] Verify retransmission, close/reset, MTU-derived MSS, and offline timeout.
- [x] Do not introduce a per-connection Trystero stream or Slirp-originated
      overlay path; TCP on the wire remains raw packets.

### O7 — Guest subnet routing and legacy removal

- [x] Verify packet-native guest-to-guest ICMP, UDP, and TCP.
- [x] Verify default-off unsolicited inbound and enabled port policy in packet-filter tests.
- [x] Verify guest-initiated return traffic works while reachability is off in packet-filter tests.
- [x] Remove `guestConnect` transport messages and stream splice code.
- [x] Remove `GC_PING` and `GC_PING_RESP` protocol constants and handlers.
- [x] Remove `tryHandleYore6Tcp`, `tryHandleKeyedLanTcp`, prefix-divert caches,
      and Slirp overlay-originator paths after their packet tests are green.
- [x] Keep roster/name resolution APIs that are not transport splices.

### O8 — Remove parallel routing and document the result

- [x] Delete application-level packet-router/default-gateway services; lwIP's
      FIB is the sole forwarding table.
- [x] Delete route conditionals from Wisp, sinks, host sockets, and apps.
- [x] Rewrite `DIVERT.md`, terminal help, TCP/IP status, and debug docs around
      routes, TUNs, and the YoreNet packet mesh.
- [x] Keep `wan0` only where the adapter label is displayed to the user.
- [x] Add a source guard that rejects `wan0` in routing, overlay, host-socket,
      tcpip binding, and cross-service API code.
- [x] Write the implementation blog post before publishing the PR.

Sequencing is strict: O1 establishes the one real routing/socket substrate;
O2–O4 prove the automatic mesh with real ICMPv6; O5–O6 complete node UDP/TCP;
O7 changes guest security-sensitive behavior and deletes the old splice only
after packet-native coverage is green.

## Acceptance matrix

| Origin | Destination | Protocol | Expected |
| --- | --- | --- | --- |
| host | self identity and `::1` | ICMPv6/TCP/UDP | local lwIP delivery, no P2P |
| host | peer identity and `::1` | ICMPv6/TCP/UDP | raw packets over `nfs6` |
| guest | peer node | ICMPv6/TCP/UDP | raw packets, replies allowed |
| guest | peer guest | ICMPv6/TCP/UDP | outbound works; remote policy applies |
| peer | local guest, reach off | unsolicited | drop |
| peer | local guest, reach on | ICMPv6/allowed port | deliver |
| any | offline/unknown overlay address | any | drop/timeout, never Wisp |
| any | clearnet address with Wisp | supported IP | `/0` route to Wisp TUN |
| any | clearnet address without Wisp | any | no route / unreachable |

Browser acceptance uses two online contexts with a glued `nfs6` transport so
it does not depend on public relays. It must cover:

- `ping bob`, Bob's identity literal, and Bob's `<prefix>::1`.
- Self ping while offline.
- Host and guest UDP echo.
- Host and guest TCP service access.
- Guest return traffic with reachability disabled.
- Unsolicited guest traffic with reachability disabled/enabled.
- Offline peer timeouts without `EOFFLINE` and without Wisp traffic.

## Mechanical verification

- tcpip.js source/build tests and the real Wasm stack integration suite.
- Golden routing tests: IPv4/IPv6 masks, `/0`, longest prefix, metric tie,
  connected/local routes, stale handles, and interface teardown.
- Packet security tests: malformed IPv6, oversize, spoofed identity, spoofed
  guest source, ambiguous `/20`, unknown sender, transit attempt, and flow-table
  exhaustion.
- Wisp regression: existing IPv4/IPv6 guest clearnet behavior through the `/0`
  route.
- Static guard: no programmatic `wan0` token outside approved presentation and
  historical-document paths.
- Repository gates: `bun run lint`, `bun run format:check`,
  `bun run typecheck`, and `bun test`.

Final verification on 2026-08-14:

- tcpip.js fork: 77 wire tests and 68 stack tests pass; changed packages pass
  TypeScript and Biome checks. The fork worktree is clean at
  `368939602f35be97cd2e35ee3300af2c3ca61f3a`.
- pc: lint, formatting, typecheck (including the route-name source guard), and
  all 2,403 unit/integration tests pass on the merge with current `main`.
- Two-browser acceptance: all 18 mesh checks pass, including node and keyed
  gateway ICMPv6/TCP/UDP, a deliberately dropped TCP SYN followed by lwIP
  retransmission, guest return traffic, opt-in guest reachability, and an
  unknown identity that neither relays nor falls through to the default route.

## Definition of done

This project is not complete at the ping demo. It is complete only when:

1. One tcpip.js/lwIP FIB selects connected, YoreNet, and `/0` routes.
2. Host and guest ICMPv6, UDP, and TCP traverse the raw packet overlay.
3. Node addresses are automatic and guest exposure remains opt-in with return
   traffic working.
4. Overlay prefixes fail closed offline and never enter Wisp.
5. `GC_PING`, `guestConnect`, TCP divert/splice, application packet routers,
   and interface-name routing decisions are gone.
6. The full unit, real-stack, and two-browser acceptance matrix is green.
