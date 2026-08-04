# vendor/tcpip.wasm — locally patched (pc#433, pc#714, IPv6)

`vendor/tcpip.wasm` is **NOT** the pristine wasm shipped in the `tcpip` npm
package. It is rebuilt from upstream source with fixes for real bugs, the
same way `vendor/doom` and `vendor/wren` are self-built wasm artifacts.

The JS bundle (`vendor/tcpip/tcpip.mjs`) is produced by `vendor/build.sh`
(with the `@tcpip/dhcp` INFORM overlay — see `JS-PATCH.md`). After bundling,
`build.sh` also binds `Stack.disableRouterAdvertisements()` → the wasm export
`pc_ra_disable` (settings-network "Enable Router Advertisements" toggle) and
`Stack.setLan6Prefix(bytes16)` → `pc_set_lan6_prefix` (keyed LAN /64, §0008).
Both bindings are asserted on every rebundle so they can't silently drop.

Eight patches are baked into the wasm: the pc#433 bridge-teardown leak, three
pc#714 guest-egress fixes (TUN-forward Ethernet headroom,
`LWIP_IP_ACCEPT_UDP_PORT`, forwarded-checksum zeroing), IPv6 dual-stack
enablement (0006), Router Advertisements (0007), and the parameterized keyed
LAN prefix (0008).

## The bug (pc#433)

`stack.interfaces.remove(bridge)` corrupted lwIP's `MEMP_SYS_TIMEOUT` pool:
after ONE bridge remove+recreate, the first inbound TCP SYN trapped the wasm
(`Assertion "sys_timeout: timeout != NULL, pool MEMP_SYS_TIMEOUT is empty"
failed at lwip/src/core/timeouts.c` → `unreachable`), and a second remove
killed `create_bridge_interface` outright.

**Root cause:** lwIP's `bridgeif_fdb_init()` arms a self-rearming
`sys_timeout(BRIDGEIF_AGE_TIMER_MS, bridgeif_age_tmr, fdb)` for the bridge's
forwarding-DB aging, and lwIP has **no bridge teardown** — `netif_remove()`
never cancels it. The tcpip.js `lwipopts.h` sizes the pool with headroom for
exactly one bridge (`MEMP_NUM_SYS_TIMEOUT = LWIP_NUM_SYS_TIMEOUT_INTERNAL + 1`),
so a single leaked bridge timer exhausts the pool (and the orphaned timer keeps
firing on freed FDB memory). DHCP/DNS/ICMP kept working because nothing on those
paths arms a *new* `sys_timeout`; the corruption stayed latent until TCP armed a
timer on an inbound connection.

## The fix

Add the missing teardown (mirrors lwIP's own init structure) and call it from
the shim's `remove_bridge_interface`:

- `bridgeif_fdb_deinit(fdb)` — `sys_untimeout(bridgeif_age_tmr, fdb)` + free FDB.
- `bridgeif_deinit(netif)` — free the FDB (via the above) + the bridge private
  state, null `netif->state`.
- `remove_bridge_interface()` calls `bridgeif_deinit(netif)` before
  `netif_remove()` + `free()`.

The two source patches are in `wasm-patches/`:
- `0001-lwip-STABLE-2_2_0-bridge-teardown.patch` (lwIP `bridgeif.c/.h` + `bridgeif_fdb.c`)
- `0002-shim-remove_bridge_interface-deinit.patch` (tcpip.js `wasm/bridge_interface.c`)

## The second bug (pc#714) — TUN-forward Ethernet-header headroom

The guest internet uplink routes a guest's off-LAN traffic to the lwIP gateway,
which **forwards** it out an L3 TUN (`wan0`), and forwards the replies back
through the bridge to the guest (`js/vnet/wan/`, `js/vnet/index.ts`). The
guest→internet direction worked; the internet→guest **return delivered exactly
one packet, then silently dropped every subsequent one**.

**Root cause:** the shim's `send_tun_interface` (`wasm/tun_interface.c`) wrapped
the inbound raw-IP packet in a `pbuf_alloc(PBUF_RAW, length, PBUF_REF)` — a
`PBUF_REF` whose payload points at external memory with **no headroom**.
Forwarding that packet out the Ethernet bridge needs `ethernet_output` →
`pbuf_add_header(p, SIZEOF_ETH_HDR)` to prepend a 14-byte Ethernet header, which
**fails on a headroom-less PBUF_REF**. The only reason the *first* packet got
through is that a not-yet-resolved ARP routes it through etharp's pending-queue,
which **copies** it into a headroom'd pbuf; once ARP is resolved every later
packet takes the direct-send path and its prepend fails. (Tap-sourced frames
never hit this: stripping their inbound Ethernet header leaves 14 bytes of
headroom for a re-prepend, which is why on-LAN and guest→internet worked.)
Smoking gun: with the guest's gateway ARP pre-resolved, *zero* return packets
arrived — even the first took the failing direct path.

**The fix** (`0003-shim-tun-forward-headroom.patch`, `wasm/tun_interface.c`):
allocate at the **LINK layer with `PBUF_RAM` and copy** —
`pbuf_alloc(PBUF_LINK, length, PBUF_RAM)` + `pbuf_take` — so the packet carries
the Ethernet-header headroom a downstream forward needs. Proven by
`js/vnet/wan/integration.test.ts` (a full guest→internet + internet→guest
round trip on the real stack) and the tap-pool ABI regression.

## The third bug (pc#714) — guest UDP silently local-delivered, never forwarded

With the headroom fix in place, guest **TCP** egress forwarded out `wan0`, but
guest **UDP** (DNS to a foreign resolver, QUIC/HTTP3, any UDP app) never left:
lwIP consumed every off-LAN guest UDP datagram locally (into `udp_input`, dropped
for want of a listener) instead of forwarding it. TCP was unaffected — a
protocol-specific asymmetry that pinned the cause to UDP's input path, not
routing.

**Root cause:** the shim's `wasm/include/lwipopts.h` defined
`#define LWIP_IP_ACCEPT_UDP_PORT(dst_port) (1)`. lwIP's `ip4_input` consults this
hook for a *not-for-us* UDP packet: if it returns true, lwIP **accepts the packet
locally** (`netif = inp; check_ip_src = 0;`) instead of forwarding it. The hook
exists narrowly so a DHCP *client* can receive an offer before it has an IP —
but defining it to `(1)` accepts **every** UDP port, so *all* off-LAN guest UDP
was swallowed. (Verified against the real stack: a guest UDP datagram to
`1.1.1.1:53` showed 0 packets on the TUN vs 1 for the equivalent TCP SYN.)

**The fix** (`0004-lwip-accept-udp-port-dhcp-only.patch`, `wasm/include/lwipopts.h`):
restrict the hook to the DHCP ports —
`((dst_port) == PP_NTOHS(67) || (dst_port) == PP_NTOHS(68))` — so DHCP still
works (a gateway DHCP server / a client offer) while every other guest UDP
forwards out `wan0` like TCP. Proven by `js/vnet/wan/udp-egress.test.ts` (a guest
UDP datagram forwards out the TUN and the Wisp reply routes back) + the full vnet
suite unchanged.

## The fourth bug (pc#714) — forwarded checksums zeroed for a NIC that isn't there

With the headroom + UDP-forward fixes in place, guest→internet SYNs reached the
slirp and it dialed Wisp, but the guest's TCP handshake **never completed**: a
real guest (Windows XP, Linux) received the SYN/ACK and immediately re-SYN'd
instead of ACKing. Captured raw, the SYN/ACK the guest received had its **IP
checksum field AND its TCP checksum field both `0x0000`** — a guest silently
drops a bad-checksum frame, so it looked like the SYN/ACK never arrived. (The
`js/vnet/wan/integration.test.ts` proof only asserted a SYN/ACK *arrived*, not
that it was well-formed, so it stayed green while every real guest failed.)

**Root cause:** lwIP `STABLE-2_2_0`'s `ip4_forward()` (`src/core/ipv4/ip4.c`),
right after the incremental IP-checksum update for the TTL decrement, does:

```c
/* Take care of setting checksums to 0 for checksum offload netifs */
if (CHECKSUM_GEN_IP || NETIF_CHECKSUM_ENABLED(inp, NETIF_CHECKSUM_GEN_IP)) {
  IPH_CHKSUM_SET(iphdr, 0);
}
switch (IPH_PROTO(iphdr)) { /* … same for TCP/UDP/ICMP … */ }
```

It zeroes the forwarded packet's IP + L4 checksums, assuming a hardware
checksum-offload NIC will refill them on TX. But our `lwipopts.h` sets
`CHECKSUM_GEN_IP/TCP/UDP = 1` and leaves `LWIP_CHECKSUM_CTRL_PER_NETIF` off, so
`NETIF_CHECKSUM_ENABLED(...)` is a compile-time `0` and the guard collapses to
`if (1)` — it zeroes on **every** forward. This wasm build has **no** hardware
offload: the tcpip.js `linkoutput` just ships bytes, nothing recomputes the
checksum, so the zeroed SYN/ACK went out `0x0000` and the guest dropped it.
(Unlike the LOCAL-output path, `ip4_output_if`, which zeroes **then** recomputes
via `inet_chksum` a few lines later — the forward path never recomputes.)

**The fix** (`0005-lwip-forward-checksum-no-offload.patch`, lwIP `ip4.c`): delete
the offload-zeroing block (the IP `if` + the TCP/UDP/ICMP `switch`). The
incremental IP-checksum update just above already keeps the IP header valid
across the TTL decrement, and forwarding changes neither the L4 payload nor the
TCP/UDP pseudo-header (src/dst IP are unchanged), so the L4 checksum stays valid
untouched. Proven by `js/vnet/wan/forward-checksum.test.ts` (validates the actual
IP + TCP checksum bytes of the forwarded SYN/ACK the guest receives; it fails
against the pre-0005 wasm with both fields `0x0000`).

All source patches are in `wasm-patches/`:
- `0001-lwip-STABLE-2_2_0-bridge-teardown.patch` (lwIP)
- `0002-shim-remove_bridge_interface-deinit.patch` (tcpip.js shim)
- `0003-shim-tun-forward-headroom.patch` (tcpip.js shim, `wasm/tun_interface.c`)
- `0004-lwip-accept-udp-port-dhcp-only.patch` (tcpip.js shim, `wasm/include/lwipopts.h`)
- `0005-lwip-forward-checksum-no-offload.patch` (lwIP `src/core/ipv4/ip4.c`)
- `0006-lwip-enable-ipv6.patch` (tcpip.js shim — dual-stack; see below)
- `0007-shim-send-router-advertisements.patch` (tcpip.js shim — RA sender; see below)
- `0008-parameterize-lan6-prefix.patch` (tcpip.js shim — keyed LAN /64 via
  `pc_set_lan6_prefix`; see below)

## IPv6 dual-stack (0006)

Upstream tcpip.js is IPv4-only (`LWIP_IPV6` off; no CORE6FILES in the Makefile;
interface create APIs take IPv4 CIDRs only). Patch 0006 turns the vendored wasm
into a dual-stack stack without a JS ABI break:

- `LWIP_IPV6=1` + `LWIP_IPV6_FORWARD=1` + CORE6FILES (nd6, ethip6, icmp6, …).
- Every interface that gets an IPv4 address also gets ULA `fdcb:0:0:2::<last-octet>`
  (mirrors `10.0.2.0/24`) plus a link-local on ethernet netifs.
- `LWIP_HOOK_IP6_ROUTE` sends non-ULA destinations out the wan0 TUN.
- Dual-stack `ip_addr_t` fixes in `tcp.c`/`udp.c`/`icmp.c` (callback signatures).

## IPv6 Router Advertisements (0007)

lwIP receives RAs; it does not send them. Patch 0007 adds a small RA sender on
the LAN bridge so guests can SLAAC onto `fdcb:0:0:2::/64` and install a default
route via the bridge link-local:

- On `create_bridge_interface`: join `ff02::2`, send an immediate RA, then a
  short initial burst (2s) followed by periodic RAs (600s).
- `LWIP_HOOK_IP6_INPUT` peeks for Router Solicitations and answers with an RA.
- RA contents: hop limit 64, router lifetime 1800s, Source LLADDR, Prefix Info
  (`fdcb:0:0:2::/64`, L+A flags). Source is the bridge link-local.
- `MEMP_NUM_SYS_TIMEOUT` bumped to `INTERNAL + 2` (bridge FDB + RA timer).
- `remove_bridge_interface` cancels the RA timer before `bridgeif_deinit`.
- Also corrects the ULA word layout from 0006 (`fdcb:0:0:2::host`, not
  `fdcb::2:0:host`) so the C prefix matches the JS `WAN_LAN6_PREFIX`.
- `EXPORT("pc_ra_disable")` — stop the current advertiser so the TCP/IP
  panel's "Enable Router Advertisements" toggle can turn RAs off without
  tearing down the bridge. `tcpip.mjs` exposes it as
  `stack.disableRouterAdvertisements()`.

wan0 stays a TUN — it does not emit RAs. The slirp still terminates off-LAN
IPv6 once lwIP forwards it.

## Keyed LAN prefix (0008)

The 2026-08-04 keyed-host-address plan gives every pc its own key-derived LAN
/64 (`fdcb:a...::/64`) instead of the shared legacy `fdcb:0:0:2::/64`. Patch
0008 parameterizes the prefix that 0006/0007 compiled in:

- A stored 4×u32 prefix (`pc_lan6_words`) defaults to the compile-time legacy
  `PC_ULA_WORD0..2` — behavior is byte-identical if JS never calls the setter.
- `EXPORT("pc_set_lan6_prefix")(w0,w1,w2,w3)` installs a new prefix. It is
  read by `pc_assign_ula` (bridge/tap/wan0 ULA assignment) and the
  `pc_ip6_route` on-LAN check at interface-create/route time, and
  **snapshotted by `pc_ra_start`** — so it takes effect for bridges created
  AFTER the call and never rewrites a live advertiser mid-flight. Call it
  before `create_bridge_interface`.
- **Word order (deliberate):** the four u32s are lwIP `ip6_addr_t` words —
  the address bytes in network order as they sit in wasm little-endian
  memory (the values `PP_HTONL(<hextet pair>)` produces). The JS binding
  converts 16 address bytes with `DataView.getUint32(i*4, /*LE*/ true)`: a
  little-endian read of the big-endian byte sequence gives a u32 whose
  little-endian store reproduces the bytes verbatim.
- **Legacy deprecation:** when the snapshotted prefix differs from the legacy
  one, the initial RA burst (the immediate RA + 2 burst RAs) carries a second
  Prefix Info option for the legacy prefix with preferred+valid lifetime 0
  (RFC 4862 §5.5.3), so guests that SLAAC'd on the old prefix drop it
  immediately. Steady-state RAs carry only the active prefix (the RA `tot`
  length grows by one `prefix_option` on burst sends only). `pc_ip6_route`
  keeps treating the legacy /64 as on-LAN so renumbering guests never leak
  to wan0. No new `sys_timeout` is armed — `MEMP_NUM_SYS_TIMEOUT` stays at
  `INTERNAL + 2`.
- `tcpip.mjs` surface: `stack.setLan6Prefix(bytes: Uint8Array(16))`, injected
  by `vendor/build.sh` next to `disableRouterAdvertisements` (throws on bad
  input, no-ops via try/catch if the wasm export is absent).

Rebuild after touching 0008: `bash vendor/tcpip/build-wasm.sh` (the script
applies 0001–0008 and writes `vendor/tcpip.wasm`), then
`bun test js/vnet/tap-pool.test.js js/vnet/wan/ipv6-ra.test.ts`.

## Why not `bun patch`?

`bun patch` cannot carry this fix. The leak is C compiled into `tcpip.wasm`, and
bun's patch format does not encode binary files — a committed binary patch
reinstalls as the *pristine* wasm (verified: the extracted, patch-hashed cache
entry is byte-identical to upstream). And there is no JS-layer lever: the binding
only calls the `remove_bridge_interface` export; lwIP exposes no `sys_untimeout`
to JS. So the wasm is a source-rebuilt committed artifact, and
`vendor/tcpip/build.json` no longer `copy`s the pristine wasm out of
`node_modules` (which would clobber this fix on the next `vendor/build.sh`).

## Rebuild

Toolchain (not in the default dev container — install per session, like
emscripten for doom/wren):

```sh
sudo apt-get install -y clang lld llvm wasi-libc libclang-rt-18-dev-wasm32
bash vendor/tcpip/build-wasm.sh          # clones upstream + lwIP, patches, builds
cd vendor && bun test ../js/vnet/tap-pool.test.js   # regression gate (real stack)
```

`build-wasm.sh` pins the upstream shim rev (`cc24c1a`) and lwIP tag
(`STABLE-2_2_0_RELEASE`) it was built from. ABI compatibility with
`tcpip.mjs@0.4.0` is proven by `js/vnet/tap-pool.test.js`, which drives a real
Linux TCP handshake through the vendored `.mjs` + this wasm.

## On a `tcpip` version bump

Bumping the `tcpip` dependency regenerates `tcpip.mjs` but **not** this wasm
(build.json no longer copies it). You MUST re-run `build-wasm.sh` against the new
version's matching upstream rev, re-check the eight patches still apply (or
re-derive them), and re-run the regression gate — otherwise the committed wasm
is stale relative to the bundled `.mjs`.
