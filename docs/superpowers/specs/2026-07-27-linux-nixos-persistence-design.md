# Persistent Linux — installed NixOS (pc companion)

**Date:** 2026-07-27  
**Status:** Implemented; preseeded-baseline production acceptance pending
**Canonical spec:** [nix-wasm#177](https://github.com/codebutler/nix-wasm/issues/177)  
**Repos:** Guest/seed/init/engine in **nix-wasm**; this doc is the **pc** half + cross-repo pointer.

---

## Direction (locked with Eric)

Behave like an **installed NixOS**, not a live USB with a sticky overlay:

1. The channel carries a reproducible **already-installed ext2 baseline** plus
   the boot trio. Legacy SquashFS installer variants remain published for old
   clients.
2. pc materializes that immutable baseline into `/dev/vdb` in bounded memory
   and persists only the later CBHD sector journal. There is no guest-side seed
   copy and no first-boot recompression of the complete installed disk.
3. Every boot mounts the state disk’s `/nix` directly — **no** squashfs overlay.
4. **Updates are entirely Nix** (Cachix / `nix-env` / profiles / generations) — **not** a new ISO.  
5. Host JS is the **bootloader**: after install, kernel/initrd come from the current generation’s boot mirror under `/Home/Library/Linux/boot/`.

Rejected: durable overlay-upper-on-forever-squashfs, `compatEpoch` ISO rebase, 9P-as-`/nix`, home-only “persistence.”

---

## pc ownership

| Piece | Where |
|---|---|
| State disk base + incremental CBHD journal | `sdk/lib/linux/internal/linux-store.ts` under `/Home/Library/Linux/`; state metadata pins the exact immutable channel base, while VFS append writes preserve every later save without rewriting prior Blob parts |
| Bootloader mirror I/O | same tree: `boot/current/{vmlinux.wasm,initramfs.cpio.gz,manifest.json}` |
| Wire `stateDisk` into boot | `kernel-service.ts` → `bootNixSystem` |
| Flush | dirty debounce + autosave + Shut Down **flush-before-kill** + synchronous `pagehide` capture followed by best-effort durable append |
| Lock / quota / Reset UI | `acquireResourceLock("cb.linux.state")`, `storageQuotaShortfall`, Reset Linux… |
| Channel ISO | stays as **installer/recovery** via `linux-channel.ts` — current clients prefer `installedVariants`, while `variants` remains the legacy SquashFS contract |
| Optional “Update Linux” | ensure online → in-guest Nix upgrade → reboot if generation changed |

Full topology, boot flows, gates (writable FS on virtio-blk, second blk, ABI), and definition of done: **nix-wasm#177**.

---

## Relationship to today’s code

| Today | After |
|---|---|
| Legacy `bootstrap.nix`: copy squashfs `/dev/vda` onto `/dev/vdb` | Current pc: materialize preseeded ext2 base, then mount `vdb` directly |
| Channel ISO republish = ship guest fixes | Cachix = ship fixes; ISO = seed/recovery only |
| Shut Down tears down with no disk flush | Machines-grade `vdb` flush |
| `/Linux` live reverse 9P | Unchanged for live peek; offline home via `/Home/Library/Linux/home` |

N2.5 “OPFS persist store paths” is superseded by disk-backed `/nix`.

The MMU and NOMMU channel images use independent installed state disks because
their PID 1/userspace closures have different process contracts. MMU retains
the legacy `state.json`/`disks/vdb` paths; NOMMU uses
`state-nommu.json`/`disks/vdb-nommu`. Boot mirrors remain mode-bound in host
metadata and are only reused when exported by the selected memory mode.

The base descriptor is part of each mode's `state*.json`. It records the
content-addressed image URL, hash, version, engine ABI, and cache URL beneath
the journal. A later channel flip therefore affects only new installs and
resets. Installed legacy zero-based journals are never silently rebased, and an
interrupted legacy first install may be discarded and restarted on the current
preseeded base because it has no committed installed metadata.
