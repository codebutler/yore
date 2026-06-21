# Wayland Phase 0 — kernel-primitive spike findings (2026-06-18)

Go/no-go on the three guest-kernel primitives a native Wayland client needs.
Run via nix-wasm `runtime/node/phase0.mjs` (browser-free `bootNode`, busybox-only
`nix:false`) against the nix-wasm-built kernel+initramfs, in the worktree
`nix-wasm@wayland-phase0` (branch off `origin/master`, commits `c9a3ef6..c210a3b`).

## Verdict: **GO** — all primitives work, **no kernel patches required.**

The riskiest unknown (nommu `MAP_SHARED`) was already supported out of the box.
Proceed to Phase 1 (virtio_wasm transport + ported virtio_wl + Sommelier).

## Results

| Primitive | Probe | Result | Notes |
|-----------|-------|--------|-------|
| AF_UNIX socket create | `t_afsock` | ✅ PASS | `CONFIG_UNIX` already enabled by the resolved `wasm32_nommu_defconfig` (no red phase). |
| AF_UNIX data path | `t_afunix` | ✅ PASS | `socketpair(AF_UNIX, SOCK_STREAM)` stream r/w both directions. |
| SCM_RIGHTS fd pass | `t_scm` | ✅ PASS | First-try. `sendmsg`/`recvmsg` cmsg + fd install (`net/core/scm.c` + `af_unix`) work. |
| MAP_SHARED coherence | `t_mapself` | ✅ PASS | nommu `MAP_SHARED` of a ramfs file works; ramfs advertises `NOMMU_MAP_DIRECT`. |
| shm + SCM combined | `t_combined` | ✅ PASS | wl_shm-shaped: draw into a pool, pass the fd via `SCM_RIGHTS`, map the same fd and read the pixels back. |
| cross-process MAP_SHARED | `t_mapx` | ✅ PASS | Two processes (shell `&`-spawned) share a `MAP_SHARED` ramfs file; bidirectional write-visibility confirmed. |

All six probes pass in one boot: `[phase0] PASS`, exit 0.

## Kernel changes applied

- `kernel.nix`: `--enable CONFIG_UNIX` — **idempotent** (Kconfig already resolves it on
  via `CONFIG_NET`/EXPERT after `olddefconfig`; the earlier grep checked only the defconfig
  *fragment*, not the resolved `.config`). Kept as explicit intent.
- **No patches.** `mm/nommu.c` + `fs/ramfs/file-nommu.c` already support shared file mmap.

## Key findings

1. **AF_UNIX is not a gate.** Already compiled via the resolved defconfig; `socket(AF_UNIX,…)`
   succeeds without any change. (The plan expected a red→green on `CONFIG_UNIX`; reality is
   better — it was never off.)
2. **SCM_RIGHTS works first-try** — the fd-passing path Wayland leans on for every buffer +
   the keymap is functional in the guest.
3. **nommu `MAP_SHARED` works, and same-address *is* the sharing.** On NOMMU there is no
   per-process virtual address space, so two `mmap(MAP_SHARED)` of the same inode/offset/len
   return the **same** address (kernel region-dedup, verified against
   `mm/nommu.c:1116–1139`: the region tree returns `pregion->vm_start`). The brief's
   `a != b` "distinct mappings" assertion was an MMU-ism and was corrected; `a == b` with a
   confirmed-writable region is the correct nommu outcome. Real two-process sharing is proven
   independently by `t_mapx`.
4. **The guest shell can background-spawn** (`/bin/t_mapx srv & … cli; wait`) — the
   busybox-only boot reaches a shell and spawns a process pair.

## Memory model caveat

Results were observed under the **current single shared `WebAssembly.Memory`** guest
(`master`), not the `mmu-fork` (per-process-memory) branch. On NOMMU today, region-dedup
gives **the same physical address to all sharers** within the one guest address space — fine
for a single guest, but it means cross-mapping sharing rides on that single-address-space
property. Per design decision #5, the Wayland buffer path will still flow through **host-visible
virtio shared-memory regions**, so the per-process-memory effort does not invalidate Phase 0:
buffers are shared by construction via virtio, not by relying on same-address dedup.

## Artifacts

- Probes: `nix-wasm/phase0-tests/{t_afsock,t_afunix,t_scm,t_mapself,t_combined,t_mapx}.c`
  (+ `Makefile`, `phase0-tests.nix`, wired into `.#wasm-initramfs`).
- Runner: `nix-wasm/runtime/node/phase0.mjs` (`bootNode({nix:false})`, greps `RESULT … PASS`).
- Branch: `nix-wasm@wayland-phase0`, commits `c9a3ef6..c210a3b` (7 commits; per-probe + the
  scaffolding-hardening pass).
