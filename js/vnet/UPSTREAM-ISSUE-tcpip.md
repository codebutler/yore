# Draft upstream issue for tcpip.js (gregnr/tcpip.js) — pc issue #433

Ready-to-file text for the lwIP `MEMP_SYS_TIMEOUT` corruption caused by
`stack.interfaces.remove()`. File it against the upstream repo, then link the
upstream issue on pc#433. Written against `tcpip` **0.4.0** (see
`vendor/tcpip/SOURCE.md`); re-verify on the latest release before filing.
The standalone repro below is a minimal extraction of our regression test
(`js/vnet/tap-pool.test.js` — the captured frames are identical).

---

**Title:** `interfaces.remove()` on a live stack corrupts lwIP's
`MEMP_SYS_TIMEOUT` pool — first inbound TCP SYN afterwards traps the wasm

## Summary

Removing a network interface from a running stack (`await
stack.interfaces.remove(bridge)`) appears to leak/exhaust lwIP's
`MEMP_SYS_TIMEOUT` pool. After ONE remove + recreate cycle, the first inbound
TCP SYN handled by the recreated interface hits:

```
Assertion "sys_timeout: timeout != NULL, pool MEMP_SYS_TIMEOUT is empty" failed
  at line 190 in lwip/src/core/timeouts.c
RuntimeError: unreachable
```

and TCP is dead stack-wide. A second remove + recreate kills
`interfaces.createBridge()` itself.

Notably, DHCP/DNS/ICMP keep working after the remove — nothing on those paths
arms a new `sys_timeout` — so the corruption is latent until the stack has a
TCP listener receiving a connection. That made it easy to ship on our side
before noticing.

## Repro (Node or Bun, tcpip 0.4.0)

```js
import { createStack } from "tcpip";

const hex = (s) => Uint8Array.from(s.match(/../g).map((b) => parseInt(b, 16)));
// ARP who-has 10.0.2.1 (teaches the bridge the guest MAC)…
const ARP_REQ = hex(
  "ffffffffffff00221538b03d08060001080006040001" +
    "00221538b03d" +
    "0a000264" +
    "000000000000" +
    "0a000201",
);
// …and a real Linux TCP SYN 10.0.2.100:46040 → 10.0.2.1:1024 (MSS/SACK/TS/WS),
// captured from a Buildroot guest.
const SYN = hex(
  "525400cb000100221538b03d08004500003c0b504000400617080a0002640a000201" +
    "b3d8040013095ccf00000000a002faf0d6610000020405b40402080a522ee46c0000000001030304",
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function buildBridge(stack) {
  const tap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:01" });
  const bridge = await stack.interfaces.createBridge({
    ports: [tap],
    mac: "52:54:00:cb:00:01",
    ip: "10.0.2.1/24",
  });
  return { tap, bridge };
}

const stack = await createStack();
// One TCP listener for the stack's lifetime — the SYN target.
const listener = await stack.tcp.listen({ port: 1024 });
(async () => {
  for await (const _ of listener) {
  }
})();

// Cycle the bridge ONCE.
const first = await buildBridge(stack);
await stack.interfaces.remove(first.bridge); // ← the corrupting call

// Recreate and drive it with a normal handshake start.
const second = await buildBridge(stack);
const writer = second.tap.writable.getWriter();
(async () => {
  for await (const _ of second.tap.readable) {
  }
})();
await writer.write(ARP_REQ);
await sleep(150);
await writer.write(SYN); // ← traps: MEMP_SYS_TIMEOUT empty → unreachable
await sleep(500);
```

Control: run the same ARP + SYN against a stack whose bridge was **never**
removed → clean SYN-ACK.

## Expected

Either `interfaces.remove()` releases whatever `sys_timeout` slots the
interface's lifetime armed (so remove/recreate is a supported pattern), or the
docs call out that interfaces cannot be removed from a live stack.

## Workaround we're using

Never remove an interface: create the bridge once with a fixed pool of tap
netifs and lease/release the taps to guests, swapping the guest byte streams
outside the stack. Works, but it fixes the port count at stack creation.

---

_(End of draft. After filing: link the upstream issue on pc#433; when a fixed
release lands, re-vendor via `vendor/build.sh`, confirm
`js/vnet/tap-pool.test.js` still passes, and decide whether the tap pool stays
— it also gives stable slot reuse — or interface add/remove returns.)_
