# Persistent Linux — installed NixOS (pc companion)

**Date:** 2026-07-27  
**Status:** Implemented; headed install/remount verification pending
**Canonical spec:** [nix-wasm#177](https://github.com/codebutler/nix-wasm/issues/177)  
**Repos:** Guest/seed/init/engine in **nix-wasm**; this doc is the **pc** half + cross-repo pointer.

---

## Direction (locked with Eric)

Behave like an **installed NixOS**, not a live USB with a sticky overlay:

1. `linux.iso` carries an **initial seed** (`base.squashfs` + boot trio).  
2. First boot **copies** that seed onto a RW state disk (`/dev/vdb`).  
3. Later boots mount that disk’s `/nix` directly — **no** squashfs overlay.  
4. **Updates are entirely Nix** (Cachix / `nix-env` / profiles / generations) — **not** a new ISO.  
5. Host JS is the **bootloader**: after install, kernel/initrd come from the current generation’s boot mirror under `/Home/Library/Linux/boot/`.

Rejected: durable overlay-upper-on-forever-squashfs, `compatEpoch` ISO rebase, 9P-as-`/nix`, home-only “persistence.”

---

## pc ownership

| Piece | Where |
|---|---|
| State disk store + incremental CBHD journal | `js/linux/linux-store.ts` under `/Home/Library/Linux/`; VFS append writes preserve every save without rewriting prior Blob parts |
| Bootloader mirror I/O | same tree: `boot/current/{vmlinux.wasm,initramfs.cpio.gz,manifest.json}` |
| Wire `stateDisk` into boot | `kernel-service.ts` → `bootNixSystem` |
| Flush | dirty debounce + autosave + Shut Down **flush-before-kill** + synchronous `pagehide` capture followed by best-effort durable append |
| Lock / quota / Reset UI | `acquireResourceLock("cb.linux.state")`, `storageQuotaShortfall`, Reset Linux… |
| Channel ISO | stays as **installer/recovery** via `linux-channel.ts` — not the update path for installed systems |
| Optional “Update Linux” | ensure online → in-guest Nix upgrade → reboot if generation changed |

Full topology, boot flows, gates (writable FS on virtio-blk, second blk, ABI), and definition of done: **nix-wasm#177**.

---

## Relationship to today’s code

| Today | After |
|---|---|
| `bootstrap.nix`: squashfs `/dev/vda` + ramfs overlay upper → `/nix` | Install copy once; installed boot mounts `vdb` |
| Channel ISO republish = ship guest fixes | Cachix = ship fixes; ISO = seed/recovery only |
| Shut Down tears down with no disk flush | Machines-grade `vdb` flush |
| `/Linux` live reverse 9P | Unchanged for live peek; offline home via `/Home/Library/Linux/home` |

N2.5 “OPFS persist store paths” is superseded by disk-backed `/nix`.

The MMU and NOMMU channel images use independent installed state disks because
their PID 1/userspace closures have different process contracts. MMU retains
the legacy `state.json`/`disks/vdb` paths; NOMMU uses
`state-nommu.json`/`disks/vdb-nommu`. Boot mirrors remain mode-bound in host
metadata and are only reused when exported by the selected memory mode.
