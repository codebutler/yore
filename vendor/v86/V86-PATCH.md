# v86 device patches (pc#642, pc#643, pc#708, ne2k multicast, VMware CPL3)

`vendor/v86/{libv86.js,v86.wasm}` are SELF-BUILT from the pinned upstream commit
plus `patches/pc-virtio-devices.patch`, `patches/pc-ne2k-multicast.patch`, and
`patches/pc-vmware-backdoor-cpl3.patch`. This documents why (the prebuilt bundle
can't reach these capabilities), what the patches change, and how to rebuild.

## Why not the prebuilt bundle?

v86's virtio devices are implemented in **JavaScript** (`src/virtio_console.js`,
`lib/9p.js`), compiled into `libv86.js` by Closure Compiler. Two capabilities pc
needs are hardcoded in that JS, with no config surface:

1. **virtio-console port names** (#642). The multiport virtio-console device
   already exists (4 ports), but every port's name is hardcoded:

   ```js
   // src/virtio_console.js — VIRTIO_CONSOLE_PORT_READY handler
   this.SendName(port, "virtio-" + port);
   ```

   The guest's udev creates `/dev/virtio-ports/<name>` from that reported name.
   Stock qemu-ga defaults to `/dev/virtio-ports/org.qemu.guest_agent.0`, so with
   the hardcoded `virtio-<n>` names it can NOT bind its canonical channel — the
   whole point of #642.

2. **virtio-9p mount tag + device count** (#643). All three 9p variants hardcode
   the mount tag and there is one PCI slot:

   ```js
   // lib/9p.js — Virtio9p / Virtio9pHandler / Virtio9pProxy
   this.configspace_tagname = [0x68, 0x6F, 0x73, 0x74, 0x39, 0x70]; // "host9p"
   // init_virtio: pci_id: 0x06 << 3, fixed I/O ports 0xA6xx
   ```

   `src/cpu.js` builds exactly one virtio-9p device (`if/else if`), so an
   fs9p-rooted guest (Arch, rooting on its own `host9p`) can't ALSO mount pc's
   VFS — #643's goal.

3. **virtio-vsock device** (#708). The stock bundle has NO vsock device — there
   is no `src/virtio_vsock.js` and no starter option for it. The patch adds one:
   a `VirtioVsock` (device id 19, PCI slot `0x09 << 3`, I/O ports `0xE6xx`–`0xE9xx`,
   guest cid 3) with the three standard vsock virtqueues (rx/tx/event). It is a
   DUMB packet pipe — the tx handler forwards each raw vsock packet as a
   `virtio-vsock-tx` bus event and `virtio-vsock-rx` events are written into
   posted rx buffers — so ALL the STREAM protocol (handshake, credit flow
   control, RST) runs on the HOST in `js/apps/machines/backends/vsock-mux.ts`
   (unit-tested, shared with the qemu-wasm backend, whose C `virtio-vsock-wasm.c`
   device is the exact same dumb-pipe split). `src/cpu.js` builds it behind a
   `virtio_vsock: true` option; `src/browser/starter.js` threads that option
   through. The gate on the pc side is the profile's `ctlVsock` flag. This gives
   a guest a NIC-independent `/Ctl` socket at `VMADDR_CID_HOST:1024`, so `pcctl`
   drives the desktop with networking off. NOTE the guest kernel needs
   `CONFIG_VIRTIO_VSOCKETS` — the committed Buildroot 6.8 image already has it
   (`vmw_vsock_virtio_transport`), so no guest rebuild was needed.

None is expressible through `new V86({...})` options, so the bundle must be
rebuilt from patched source. (The Rust/wasm CPU core is unchanged — only the JS
devices — but we rebuild both artifacts from one commit so the ABI matches.)

## What the patches change

### `patches/pc-ne2k-multicast.patch`

Upstream `Ne2k.prototype.receive` stubs multicast with `// XXX` + `return`, so
when the guest enables AM (rxcr bit 3) every ethernet multicast frame is
dropped. IPv6 NDP (Router Advertisements / Neighbor Solicitations to
`33:33:…`) never reaches the guest — link-local still forms from the MAC, but
SLAAC never completes. This is why Windows XP (inbox ne2k) and default-ne2k
Linux profiles on v86 showed `fe80::` with no `fdcb:0:0:2::/64` ULA after
`ipv6 install` / with IPv6 enabled. The patch accepts multicast when AM is set
(MAR hash not consulted; mar defaults to all-ones).

### `patches/pc-virtio-devices.patch`

Against the pinned commit in `build.sh`:

- **`src/virtio_console.js`** — `VirtioConsole(cpu, bus, port_config)`. When
  `port_config` (an array of `{ name?, console? }`) is supplied, the port count
  = its length, each port reports the given name (falling back to `virtio-<n>`),
  and only ports flagged `console: true` are announced as console ports (a
  guest-agent DATA port must not be a console). No config → the exact legacy
  behavior (4 console ports named `virtio-<n>`). `port_config` is added to the
  save-state.
- **`lib/9p.js`** — `encode_9p_tag()` (string|bytes → tag, default `host9p`);
  `slot_for_9p_device(i)` (distinct PCI id + 0x1000-aligned I/O-port window per
  device: device 0 = the historic slot, device 1 → pci `0x0D<<3` / ports
  `0xE6xx`, etc.); `init_virtio(..., slot)` uses the slot's pci_id + port base;
  `Virtio9p` / `Virtio9pHandler` / `Virtio9pProxy` take an optional
  `{ tag, slot }`. All defaults reproduce the original single-`host9p`-device
  behavior.
- **`src/cpu.js`** — the primary 9p device takes `{ tag: settings.ninep_tag }`;
  a new `settings.extra9p` array builds ADDITIONAL `Virtio9pHandler` devices,
  each on `slot_for_9p_device(i+1)` with its own tag, stored in
  `this.devices.virtio_9p_extra` (save-state slot `state[90]`, reset + set_state
  iterated). `VirtioConsole` is constructed with `settings.virtio_console_ports`.
  Also a defensive `state[82] &&` guard on the virtio-console set_state (so
  enabling the device doesn't crash restore of an older save-state that lacks
  it — matches the existing `vmware` guard).
- **`src/browser/starter.js`** — plumbs the new options into settings:
  `virtio_console.ports` → `settings.virtio_console_ports`;
  `filesystem.mount_tag` → `settings.ninep_tag`; `extra_filesystems: [{ handle9p,
  mount_tag }]` → `settings.extra9p`.

All changes are backward compatible: without the new options every device
behaves exactly as upstream (verified — existing v86 profiles boot unchanged).

### `patches/pc-vmware-backdoor-cpl3.patch`

Seams so official VMware Tools can install **and** absolute mouse actually
tracks under Machines (which disables v86's DOM MouseAdapter):

1. **`src/rust/cpu/cpu.rs`** — `test_privileges_for_io` returns true for ports
   `0x5658` / `0x5659` when `VMWARE_HYPERVISOR_PORT` is set, matching real
   VMware's ring-3 backdoor privilege. Without this, `setup.exe`'s user-mode
   `IN EAX, DX` `#GP`s and Tools reports "should only be installed inside a
   virtual machine." (Kernel `vmmouse.sys` already works at CPL0.)
2. **`src/vmware.js`** — `GETVERSION` sets `ECX = 4` (Workstation product type)
   alongside the magic in `EBX`, matching open-vm-tools / QEMU's vmport ABI.
3. **`src/vmware.js` + `src/ps2.js`** — on every absolute/relative queue push
   (including coalesced overwrites), call `ps2.mouse_fake_event()` **directly**
   (QEMU's `ps2_mouse_fake_event` / `i8042_isa_mouse_fake_event`). Must not use
   `bus.send`: v86's BusConnector only delivers to the paired half, and both
   devices sit on the emulator-side bus — a same-side `mouse-ps2-notify` was a
   silent no-op (click-only cursor after Tools install). `mouse_fake_event`
   always stuffs one PS/2 packet (`dx+=1` via `send_mouse_packet`, bypassing
   stream/`use_mouse` gates) — a bare PIC IRQ12 with OBF clear can bugcheck
   Windows `i8042prt` mid-install. If the aux buffer is already unread, only
   re-pulse (flooding sticks `next_byte_is_ready`). Machines dual-sends host
   `mouse-delta` with every `mouse-absolute` (see `v86.ts`), and Shift+click
   forces relative pointer-lock capture when seamless mode is wedged.

This does **not** implement GuestRPC / high-bandwidth port `0x5659` messaging.
Full Tools services (shared folders, clipboard via Tools) still won't work.

## pc-side consumers

- `js/apps/machines/backends/v86-worker.ts` — builds `virtio_console: { ports:
  [{console:true}, {name:"org.qemu.guest_agent.0"}] }` when a profile sets
  `virtio_serial`, and `extra_filesystems` when it sets `pc_vfs_9p_extra`; relays
  each named port + extra 9p device over postMessage.
- `js/apps/machines/backends/v86.ts` + `v86-serial-bridge.ts` — expose the named
  agent port as the `serial(1)` byte channel (preferred over COM2; COM2 remains
  the fallback), and one 9P host bridge per device index.
- `js/apps/machines/backends/v86-catalog.ts` — `buildroot`/`buildroot6` set
  `virtio_serial: true`; `archlinux-boot` sets `pc_vfs_9p_extra`.

## Rebuild

See `SOURCE.md` § Rebuild. In short: `bash vendor/v86/build.sh` (needs
rust+clang+java, not in the default container). On a version bump, re-apply the
patch against the new upstream tree, fix conflicts, regenerate the patch, and
rerun the build. Then verify a guest still boots headless in the Machines app.
