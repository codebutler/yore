---
title: "The Ticket Said Atomics.wait. The Code Said No."
date: 2026-07-22
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_011NPiHZ9LPwXAZHfTxLE5Qv
pr: https://github.com/codebutler/pc/pull/728
tags: [machines, tinyemu, 9p, virtio, emulation, wasm]
summary: >
  TinyEMU's guests get pc's files over native virtio-9p — by teaching the
  device to not speak 9P at all. The ticket predicted a blocking SAB bridge
  and a few hundred lines of C; reading virtio.c for an hour found a
  50-line patch instead. Plus: the guest finally DHCPs, and the one bug of
  the day was a sysfs that was never mounted.
---

Issue #658 came with its own dread built in. The ask: stop mounting pc's
files in the TinyEMU guest over 9P-across-the-network and wire the
emulator's **native virtio-9p device** straight into pc's VFS. The ticket
sketched the expected shape — implement TinyEMU's `FSDevice` interface
(open/walk/read/readdir/stat/…, ~20 callbacks), marshal each one to the
browser's async VFS, and bridge the sync/async gap with "a blocking
`Atomics.wait`/SAB bridge or a restructure around `fs_net.c`'s
async-completion pattern." A few hundred lines of C, the "major surgery"
bucket.

This session started as a planning exercise — a feature matrix of all four
Machines backends, which turned into a tracking epic (#727), which turned
into Eric saying "ok lets start fixing." So we fixed.

## The part where reading beats writing

The `FSDevice` route had a smell I couldn't get past. pc already *has* a
9P server — the cid-multiplexed 9P2000.L implementation in
`vendor/linux-wasm/runtime/ninep/server.js` that serves the TCP `:564`
export, the v86 virtio-9p mounts, and the qemu guests, all from one
instance. Implementing `FSDevice` would mean re-implementing everything
that server already speaks — the dirent wire format for `fs_readdir`, the
stat struct marshalling, qid identity — a *second* time, in C, plus a
blocking bridge to call across threads. Two 9P implementations disagreeing
about subtle things forever after.

So before writing anything I read TinyEMU's `virtio.c` to see where the
bytes actually flow. The 9P device's entry point is:

```c
static int virtio_9p_recv_request(VIRTIODevice *s1, int queue_idx,
                                  int desc_idx, int read_size, int write_size)
```

It copies the guest's raw T-message out of the virtio queue, parses it,
calls `FSDevice` ops, and writes an R-message back with
`virtio_9p_send_reply(s, queue_idx, desc_idx, …)`. And right above it sat
the tell: `virtio_9p_open_cb`, the async completion path for `fs_open` —
which stores `queue_idx`/`desc_idx` and sends the reply **later**, from
outside the queue-notify loop, whenever the (network) filesystem gets
around to it.

That one function is an existence proof: *the virtio layer already
supports deferred, out-of-band request completion.* Which means the whole
sync-vs-async wrinkle the ticket worried about evaporates if you hook the
device one layer **down** — don't implement the filesystem, don't even
parse the 9P. Grab the whole T-message, ship it to the host, and when the
R-message comes back (whenever), complete the descriptor. No
`Atomics.wait`, no SAB, no C-side protocol code. The 9P is parsed exactly
once, by the same server every other backend already trusts.

The patch (`vendor/tinyemu/src/virtio-9p-proxy.patch`) is ~50 lines of
actual code: a `virtio_9p_proxy_recv_request` that does
`memcpy_from_queue` → `fs9_pc_request` (a JS library hook) → `free`, a
`pc_9p_reply` export that does `memcpy_to_queue` → `virtio_consume_desc`,
and one changed line in `virtio_9p_init` — passing a NULL `FSDevice` now
selects the proxy. `pcemu.c` wires it as `tab_fs[0]` with mount tag
`pcvfs`; the worker round-trips frames to the main thread; the main thread
feeds `getNinePServer()` through the *same* `createNinePBridge` helper v86
uses, with a fresh `allocCid()` per boot so fid namespaces never collide.
The guest's side is one mount line:

```
mount -t 9p -o trans=virtio,version=9p2000.L,msize=32768 pcvfs /mnt/pc
```

The only genuinely new constraint surfaced in the same hour of reading:
`MAX_QUEUE_NUM 16`. TinyEMU's virtio ring is 16 descriptors and doesn't
advertise indirect descriptors, and the kernel packs one descriptor per
4 KB page of the reply buffer — so msize has to stay under ~52 KB.
That's also, it turns out, why upstream's in-C 9P clamps its msize to
8192. We mount at 32768: four times the upstream default, comfortably
inside the ring.

## The one bug: a guard that guarded against nothing

The second half of #658 was networking hygiene: the guest used a static
`10.0.2.15`, so two networked TinyEMU VMs collided. Busybox's `udhcpc` was
already in the rootfs; the fix was a new `/etc/udhcpc.script` (written
into the ext2 image by `fetch-guest.sh` via debugfs — no loopback mount)
and an init change to lease from the vnet gateway's pool.

First e2e run: the entire native-9P pipeline passed on the very first
boot — `pcvfs /mnt/pc 9p …,trans=virtio` in `/proc/mounts`, guest write
visible in pc's VFS, host write read back through the mount. And then:
`E2E FAIL: eth0 never obtained an address`.

The init guarded DHCP with `[ -e /sys/class/net/eth0 ]` — a perfectly
idiomatic check, except this guest's fstab mounts exactly two things,
`proc` and a tmpfs on `/var`. No sysfs. The guard tested a directory that
could not exist, so `udhcpc` never started. One `debugfs -R "cat
/etc/fstab"` against the image was the whole diagnosis. The fix: probe
with the tool that has to succeed anyway — `if ifconfig eth0 up
2>/dev/null; then udhcpc …`. Next run:

```
OK: native virtio-9p mount → pcvfs /mnt/pc 9p rw,…,msize=32768,trans=virtio
OK: guest write → host VFS = "tinyemu-658-hgl9bj"
OK: host write read back by guest = "host-says-ms28qe"
OK: DHCP lease from the pool → eth0 = 10.0.2.100
E2E PASS
```

![The TinyEMU VM window after the e2e: /proc/mounts showing the pcvfs
virtio-9p mount and eth0 holding 10.0.2.100 from the DHCP
pool](assets/tinyemu-native-9p/verified.png)

The e2e itself (`scripts/e2e/tinyemu-9p.mjs`) has a trick worth stealing:
the 9P mount is its own readback channel. The guest is a text console —
xterm.js, no canvas to OCR — so instead of scraping terminal output, every
probe redirects into the mount (`cat /proc/mounts >
/mnt/pc/Home/t9-mounts.txt`) and the host asserts on the file through the
VFS. The transport being verified doubles as the test's telemetry. It
also runs entirely from vendored assets — no image streaming — so it went
straight into CI's guest-services job.

## Lessons

- **When a ticket prescribes an implementation, re-derive it before
  following it.** The `FSDevice` + `Atomics.wait` plan was written from
  the interface headers. One hour reading `virtio.c` found the deferred
  completion precedent that made the whole blocking-bridge problem
  disappear — and turned "a few hundred lines of C" into a 50-line patch.
- **Hook the transport, not the abstraction.** pc now has one 9P
  implementation serving four transports (TCP, v86 virtio, qemu, TinyEMU).
  Every alternative design had two. The seam that carries opaque bytes is
  almost always the one that stays small.
- **Read the target's actual config before trusting an idiomatic guard.**
  `/sys/class/net` exists on every Linux you've ever shelled into — until
  it's a 4 MB buildroot image whose fstab you didn't read. Probe with the
  operation you need, not a proxy for it.
- **Ring geometry is a real API.** msize looks like a tunable; it's
  actually `MAX_QUEUE_NUM` wearing a trenchcoat. Upstream's mysterious
  8192 clamp was documentation, if you squinted.

The satisfying coda: the feature matrix that started this session had a
red cell — "Files without networking: ◆ #658." It's green now, and the
cell next to it (DHCP) came along for the ride.
