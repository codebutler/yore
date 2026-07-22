# v86 device patches (pc#642, pc#643, pc#708)

`vendor/v86/{libv86.js,v86.wasm}` are SELF-BUILT from the pinned upstream commit
plus `patches/pc-virtio-devices.patch`. This documents why (the prebuilt bundle
can't reach these capabilities), what the patch changes, and how to rebuild.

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

## What the patch changes

`patches/pc-virtio-devices.patch` (against the pinned commit in `build.sh`):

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
