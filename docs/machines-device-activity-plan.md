# Machines statusbar device activity — full plan

Goal: every VirtualBox-style statusbar glyph blinks on **real guest I/O** for
that device — across v86, QEMU, TinyEMU, Mini vMac, and mock. Network and
audio already pulse; this plan closes disk / CD / floppy / 9p.

Verified against the tree on `cursor/machines-audio-speaker-icon-5caa`
(libv86 bus events, qemu-worker MEMFS paths, wasm-worker disk API, TinyEMU
pclib pattern). No aspirational hooks.

---

## Contract (Step 0) — required before any backend

Today activity is kind-only (`pulse("hdd")` flashes every `hdd` glyph).
TinyEMU and v86-with-yorevfs report **two** HDDs. Independent LEDs need an id.

### Types (`backend-types.ts`)

```ts
export interface MachineDevice {
  kind: MachineDeviceKind;
  /** Stable id when two devices share a kind (e.g. "root" vs "yorevfs"). */
  id?: string;
  label?: string;
}

/** Activity key: kind, plus id when the backend distinguishes siblings. */
export type DeviceActivityKey = {
  kind: MachineDeviceKind;
  id?: string;
};
```

`VmHandle.onActivity`:

```ts
onActivity?(cb: (key: DeviceActivityKey) => void): void;
```

### Emitter (`device-activity.ts`)

- `pulse(kind, id?)` — throttle key = `id ? `${kind}:${id}` : kind`
- Listener receives `{ kind, id? }`
- Keep 100ms throttle (same as network tray)
- Unit tests: per-key throttle; `hdd`+`root` independent of `hdd`+`yorevfs`

Convenience: `pulse("hdd")` with no id still works (flashes all hdd glyphs —
fine for single-disk backends).

### View (`vm-view.ts`)

- `noteActivity({ kind, id? })`
- `activityGen: Signal<Record<string, number>>` keyed by `${kind}:${id ?? ""}`
- `armActivityFlash(dev, icon)` watches the key for **that** device:
  - if `dev.id` set → only that key
  - if `dev.id` omitted → key `${kind}:` (backends that pulse without id)
- Keep the bindWidget rule: **never read `activityGen` during cluster render**
  (that bug already bit us once)

### Index

```ts
handle?.onActivity?.((key) => vmView.noteActivity(key));
```

### Shared worker→host message (all disk backends)

```ts
{ type: "disk-activity"; kind: "hdd" | "cdrom" | "floppy"; id?: string }
```

Host: `activity.pulse(m.kind, m.id)`.

Do **not** invent per-backend message names.

---

## Step 1 — v86 (IDE + 9p)

### Verified facts

- libv86 emits `ide-read-end` / `ide-write-end` with
  `[channel_nr, byte_count, sector_count]`
  (`vendor/v86/libv86.js` `report_read_end` / `report_write`).
- `add_listener` registers on the bus pair the IDE uses — same path as
  `net0-send` / `dac-send-data`.
- Fresh gallery init: channel **0** = primary (hda), channel **1** =
  secondary ATAPI CD (always constructed, even empty).
- fda is FDC, not IDE — **no** floppy bus events. v86 `devices[]` has no
  floppy. No floppy LED on v86.
- Empty CD PIO errors without `report_read_*` — no false pulses.
- `insertCd` fills existing secondary ATAPI — channel map unchanged.
- Modern saves use state slot a[85] (secondary present). Ancient a[56]/a[57]
  primary-only layouts can put CD on channel 0; Machines gallery boots always
  create secondary first. Document: mapping is for normal/secondary layout
  (what we ship). Optional harden: if
  `emulator.v86.cpu.devices.ide.primary.master.is_atapi` then channel 0 →
  cdrom (only if we ever restore a[56] snapshots in practice).
- `download-progress` is CDN asset fetch — **never** pulse disk from it.
- pc_vfs uses `handle9p` (`md`), which does **not** emit bus `9p-*-end`.
  Those bus events only fire on internal `fs9p` (`ld`). pc_vfs traffic
  already arrives as worker `9p-request` with `dev` index.

### Worker (`v86-worker.ts`)

In the post-`new V86` listener block (with net/audio), before `ready`:

```ts
const ideKind = (ch: number): "hdd" | "cdrom" | null =>
  ch === 1 ? "cdrom" : ch === 0 ? "hdd" : null;

emulator.add_listener("ide-read-end", (data) => {
  const kind = ideKind(data?.[0]);
  if (kind) self.postMessage({ type: "disk-activity", kind, id: kind === "hdd" ? "root" : "cdrom" });
});
emulator.add_listener("ide-write-end", (data) => {
  const kind = ideKind(data?.[0]);
  if (kind) self.postMessage({ type: "disk-activity", kind, id: kind === "hdd" ? "root" : "cdrom" });
});
```

No worker-side throttle (host emitter throttles). No transfer list.

### Host (`v86.ts`)

1. Extend `WorkerToHost` with `disk-activity`.
2. `case "disk-activity": activity.pulse(m.kind, m.id);`
3. `case "9p-request":` (existing) — also
   `activity.pulse("hdd", m.dev === 1 ? "yorevfs-extra" : "yorevfs")` then
   existing bridge handling.
4. **devices[]** (replace hardcoded list):

```ts
devices: [
  { kind: "hdd", id: "root" },
  { kind: "cdrom", id: "cdrom" },
  ...(config.pc_vfs_9p || config.pc_vfs_9p_extra
    ? [
        {
          kind: "hdd" as const,
          id: config.pc_vfs_9p_extra && !config.pc_vfs_9p ? "yorevfs-extra" : "yorevfs",
          label: "pc files (virtio-9p)",
        },
        // If BOTH primary + extra exist, list both:
        // { id: "yorevfs", label: "…" }, { id: "yorevfs-extra", label: "…" }
      ]
    : []),
  { kind: "network" },
  { kind: "audio", label: "Sound Blaster 16 + PC speaker" },
],
```

When both `pc_vfs_9p` and `pc_vfs_9p_extra` are set (Arch), emit **two** 9p
rows with ids `yorevfs` (dev 0) and `yorevfs-extra` (dev 1), matching
`makeHandle9p(dev)` indices already on `9p-request`.

Internal Arch `filesystem: {baseurl,…}` (`ld`) also emits bus `9p-*-end`
with no device index — that traffic is the *guest root image via 9p*, not
ATA. Pulse as `{ kind: "hdd", id: "root9p" }` only if we add a matching
devices row; otherwise leave those bus events unwired so we don't light the
ATA `root` glyph for 9p-backed root. **Decision: do not listen to bus
`9p-*-end`.** ATA `root` = IDE only; pc_vfs = `9p-request` only. Arch's
internal basefs 9p stays without its own LED unless we later add a device
row for it.

### Acceptance

- FreeDOS / any hda guest: directory listings flash `root` HDD, not CD.
- ATAPI read (e.g. `dir d:` with ISO inserted): flashes CD only.
- Arch with yorevfs: reading `/mnt/yorevfs` (or tagged mount) flashes yorevfs HDD
  only.
- Boot download progress: no disk LED.

---

## Step 2 — QEMU (MEMFS wrap)

### Verified facts

- Guest reads of lazy/Blob media hit `createLazyPartsFile` →
  `stream_ops.read` we already own (`qemu-worker.ts`).
- Whole-file media is `FS.writeFile("/pack/media.img", …)` then stock MEMFS
  ops — **must wrap after writeFile**.
- `node.stream_ops` for normal files is the **shared**
  `MEMFS.ops_table.file.stream` object. Mutating in place wraps BIOS too.
  **Always shallow-copy** before assigning (lazy path already does).
- `FS.open` copies `stream_ops` by reference — wrap before QEMU opens the
  drive; durable for the node lifetime.
- Tools CD: new `/pack/toolscd-N.iso` per insert — wrap each file after
  `writeFile`, **before** `monitorCmd("change toolscd …")`.
- Floppy = same `/pack/media.img` with `if=floppy`; kind from `media.kind`.
- Native profiles use `/pack/rootfs.bin` (and arch-specific names), not
  `media.img` — wrap those rootfs files as `hdd`/`root`. Do **not** wrap
  BIOS / `bzImage` / `Image*`.
- Lazy hda uses `snapshot=on`; writes go to qcow2 under `/var/tmp`, not
  `media.img`. Reads of dirty clusters also hit the overlay.
- `disk-fetch` = CDN part download forensics — **never** an LED.
- No QMP; HMP text is not an activity API.

### Helper (`qemu-worker.ts`)

```ts
function wrapDiskActivity(
  node: FSNode,
  kind: "hdd" | "cdrom" | "floppy",
  id?: string,
): void {
  if ((node as { _cbDiskAct?: boolean })._cbDiskAct) return;
  (node as { _cbDiskAct?: boolean })._cbDiskAct = true;
  const ops = { ...node.stream_ops };
  const prevRead = ops.read;
  const prevWrite = ops.write;
  const fire = () =>
    self.postMessage({ type: "disk-activity", kind, id });
  ops.read = (stream, buffer, offset, length, position) => {
    const n = prevRead.call(ops, stream, buffer, offset, length, position);
    if (n > 0) fire();
    return n;
  };
  if (prevWrite) {
    ops.write = (stream, buffer, offset, length, position, canOwn) => {
      const n = prevWrite.call(
        ops,
        stream,
        buffer,
        offset,
        length,
        position,
        canOwn,
      );
      if (n > 0) fire();
      return n;
    };
  }
  node.stream_ops = ops;
  // Lazy nodes also expose contents.get (mmap / byte fallback) — wrap it.
  const c = node.contents;
  if (c && typeof c.get === "function") {
    const prevGet = c.get.bind(c);
    c.get = (idx: number) => {
      const v = prevGet(idx);
      if (v !== undefined) fire();
      return v;
    };
  }
}
```

Host throttle is enough; optional 100ms guard inside `fire` if boot storms
the queue before the host listener is attached (listener is registered
before guest runs, so host throttle is sufficient).

### Call sites

| When | Path | kind | id |
|------|------|------|-----|
| End of `createLazyPartsFile` (both branches) | that node | from `media.kind` | `"boot"` |
| `preRun` after pack `writeFile` loop | `/pack/media.img` if present | from `media.kind` | `"boot"` |
| Same | `/pack/rootfs.bin`, `rootfs-aarch64.bin`, `rootfs-riscv64.bin` if present | `hdd` | `"root"` |
| `insertToolsCd` after writeFile, before HMP change | `/pack/toolscd-N.iso` | `cdrom` | `"toolscd"` |

`media.kind` mapping: `fda`→`floppy`, `hda`→`hdd`, `cdrom`→`cdrom`.
Already on the init message (`m.media.kind`) — no new init fields.

### Overlay writes/reads (`/var/tmp`)

After `FS.mkdir("/var/tmp")`, install an open hook once:

```ts
const origOpen = FS.open.bind(FS);
FS.open = (path, flags, mode) => {
  const stream = origOpen(path, flags, mode);
  const p = typeof path === "string" ? path : path?.path;
  if (
    typeof p === "string" &&
    p.startsWith("/var/tmp/") &&
    stream?.node
  ) {
    wrapDiskActivity(stream.node, "hdd", "boot");
  }
  return stream;
};
```

First QEMU open of the qcow2 overlay wraps that node; subsequent
read/write through its copied `stream_ops` pulse `hdd`/`boot`. Do not
globally patch `MEMFS.ops_table`.

### Host (`qemu.ts`)

- `WorkerToHost` += `disk-activity`
- `case "disk-activity": activity.pulse(m.kind, m.id);`
- **devices[]** ids:

```ts
{
  kind: bootKind, // floppy|cdrom|hdd from media.kind, else hdd
  id: media ? "boot" : "root",
},
...(opticalDrive && media?.kind !== "cdrom"
  ? [{ kind: "cdrom" as const, id: "toolscd" }]
  : []),
...(netPort ? [{ kind: "network" as const }] : []),
...(audio ? [{ kind: "audio" as const, label: "…" }] : []),
```

### Acceptance

- Lazy Windows/Linux boot: HDD blinks on guest reads; CDN `disk-fetch` does
  not drive the LED by itself (cache-hit reads still blink via
  `stream_ops.read`).
- `snapshot=on` write workload: overlay open-hook → HDD blinks on writes.
- Tools CD insert + guest read: only `toolscd` CD blinks.
- Floppy profile: `floppy` glyph blinks, not hdd.
- Native `qemu-linux-*`: `root` HDD blinks; BIOS reads silent.

---

## Step 3 — Mini vMac

### Verified facts

- Every guest disk op goes through `workerApi.disks.read` / `.write` in
  `sdk/lib/emulator/internal/emulator-worker.ts`.
- Worker main loop blocks in `Atomics.wait` and does **not** service
  inbound postMessages after boot — but **outbound** `postMessage` from
  inside `disks.*` works (same as video/audio).
- Host `worker-host.ts` `onmessage` currently handles only `video` / `exit`.
- Only Mini vMac uses this worker in production.
- `minivmac.ts` has no activity emitter yet; manager already wires
  `onActivity` when present.
- `exclusive` / emscripten-slot unchanged by adding a signal.

### Changes

1. **`emulator-worker.ts`** — after the byte copy in `read` and `write`,
   throttled (~100ms) `self.postMessage({ type: "disk-activity", kind: "hdd", id: "root" })`.
   Message name matches the shared vocabulary (not a one-off `"disk"`).

2. **`worker-host.ts`** — extend opts + onmessage:

```ts
onDiskActivity?: () => void;
// ...
} else if (m.type === "disk-activity") {
  opts.onDiskActivity?.();
}
```

3. **`minivmac.ts`**:

```ts
const activity = createActivityEmitter();
const engine = await startEngine({
  …,
  onDiskActivity: () => activity.pulse("hdd", "root"),
});
// return VmHandle with:
devices: [{ kind: "hdd", id: "root" }],
onActivity: (cb) => activity.onActivity(cb),
```

### Acceptance

- Boot System disk: HDD LED flashes during Finder I/O.
- Pause does not need to suppress pulses (guest still runs; LED truthfully
  shows disk activity).

---

## Step 4 — TinyEMU

### Verified facts

- Rootfs I/O is `bf_read_async` / `bf_write_async` in
  `vendor/tinyemu/src/pcemu.c`. COW hits skip `fread`; writes never touch
  MEMFS. **FS.wrap / post-`writeFile` wrap cannot see warm reads or any
  writes.** Must patch C.
- Bridge pattern is pclib `--js-library` → `Module.pcOn*` (see
  `net_recv_packet`, `fs9_pc_request`). **Zero EM_ASM in this tree** — do
  not introduce it; follow pclib.
- 9p already posts `{ type: "9p-request", id, bytes }` every T-message;
  host can pulse without touching the bridge reply path.
- Rebuild: `EMSDK=… vendor/tinyemu/build.sh` → commit
  `tinyemu-riscv64.mjs` + `tinyemu-riscv64.wasm` + edited
  `src/pcemu.c` + `src/pclib.js`. emcc **not** in default cloud image —
  install emsdk 3.1.74 per `SOURCE.md` as part of this step (not a spike:
  documented pin + script).

### C + pclib

**`pclib.js`** — add alongside existing exports:

```js
pc_disk_activity: function () {
  if (Module.pcOnDiskActivity) Module.pcOnDiskActivity();
},
```

**`pcemu.c`** — `extern void pc_disk_activity(void);` with the other
externs; call once at entry of `bf_read_async` and `bf_write_async`
(covers COW + fread + all writes in one place).

### Worker / host

**`tinyemu-worker.ts`:**

```ts
Module.pcOnDiskActivity = () => {
  // light throttle optional
  scope.postMessage({ type: "disk-activity", kind: "hdd", id: "root" });
};
```

**`tinyemu.ts`:**

```ts
case "disk-activity":
  activity.pulse(m.kind, m.id);
  break;
case "9p-request":
  activity.pulse("hdd", "yorevfs");
  ninepBridge?.handleRequest(m.id, m.bytes);
  break;
```

**devices[]:**

```ts
{ kind: "hdd", id: "root", label: "rootfs (virtio-block)" },
...(config.pcVfs9p
  ? [{ kind: "hdd", id: "yorevfs", label: "pc files (virtio-9p)" }]
  : []),
...(config.net ? [{ kind: "network" }] : []),
```

### Rebuild checklist (this step owns it)

1. Install emsdk 3.1.74 (or use existing `$EMSDK`).
2. `EMSDK=$PWD/emsdk vendor/tinyemu/build.sh`
3. Boot riscv64 profile; confirm root HDD blinks on `ls` / writes.
4. Commit wasm + mjs + src diffs together.

### Acceptance

- Cold and COW re-reads both blink `root`.
- Guest writes blink `root`.
- 9p traffic blinks `yorevfs` only.
- Bridge round-trip (9p-request → 9p-reply) still passes existing tests.

---

## Step 5 — Mock + visual proof

- Mock already cycles kinds; switch to `pulse(kind, id)` with ids matching
  devices (`root`, `cdrom`, `audio` has no id).
- Add `network` to mock devices + pulse cycle so every common glyph is
  screenshot-testable.
- Playwright: boot mock; wait until a statusbar `.px-hdd` / `.px-cd` /
  `.px-speaker` shows `filter` containing `brightness` (proven pattern).
- Screenshot for PR / blog update.

---

## Step 6 — Tests (land with each step)

| Step | Tests |
|------|-------|
| 0 | `device-activity.test.ts` — keyed throttle; listener payload with id |
| 1 | Pure helper test: `ideKind(0/1)` → hdd/cdrom; registry/devices shape if extracted |
| 2 | Pure `mediaKind` mapping test; optional wrap unit with fake node ops |
| 3 | Optional: worker-host passes `onDiskActivity` when message received (fake worker) |
| 4 | Existing 9p bridge tests still pass; manual riscv boot |
| 5 | Playwright assert on mock |

Full gates before merge: `bun run lint && format:check && typecheck && bun test`.

---

## Explicit non-sources of LEDs

| Signal | Why not |
|--------|---------|
| QEMU `disk-fetch` | CDN part download, not guest I/O |
| v86 `download-progress` | Boot asset fetch |
| QEMU HMP `info blockstats` | Text monitor, no QMP, poll/lag |
| Global `MEMFS.ops_table` mutation | False pulses on BIOS/kernel |
| TinyEMU MEMFS wrap of `root.bin` | Misses COW reads and all writes |
| v86 bus `9p-*-end` for pc_vfs | handle9p never emits them |

---

## Order of work

| Order | Step | Depends on |
|-------|------|------------|
| 1 | Step 0 contract (types, emitter, view, index) | — |
| 2 | Step 1 v86 | Step 0 |
| 3 | Step 2 QEMU | Step 0 |
| 4 | Step 3 Mini vMac | Step 0 |
| 5 | Step 4 TinyEMU (+ emsdk rebuild) | Step 0 |
| 6 | Step 5 mock + Playwright screenshots | Steps 1–4 preferred |

Steps 1–3 are independent after Step 0 and can be separate commits on one
branch. Step 4 is last only because of the wasm rebuild artifact size /
emsdk install — not because of design uncertainty.

---

## Done when

- [x] Dual-HDD guests flash the correct glyph only (id-keyed)
- [x] v86: ATA root + ATAPI CD + pc_vfs (via 9p-request) work; no CDN false pulses
- [x] QEMU: boot medium, rootfs, tools CD, `/var/tmp` overlay, floppy kind all work; no disk-fetch LEDs
- [x] Mini vMac: disks.read/write pulse HDD
- [x] TinyEMU: C+pclib root pulses + 9p yorevfs pulses; rebuilt wasm committed
- [x] Mock + Playwright prove the flash visually
- [x] CI gates green; blog post updated to cover disk LEDs (same session PR)
