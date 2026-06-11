# scripts/linux-audit

Offline audits of the **linux-wasm guest** (pc's Linux app — `docs/linux.md`,
issue #137). These analyze the *source* the committed `vendor/linux-wasm`
artifacts are built from; they need **no toolchain build** (no LLVM, no kernel
compile) — just quick git clones.

## Why

The wasm Linux port maps each syscall to a **typed indirect call** into the
kernel's `sys_call_table` (`arch/wasm/kernel/traps.c` `__wasm_syscall_N`). If
musl invokes a syscall through a call site whose argument count differs from the
kernel's `SYSCALL_DEFINEk` arity, that's a wasm **function-signature mismatch
trap in kernel mode** → instant `"Aiee, killing interrupt handler!"` panic.
This is the most dangerous of the three guest-gap classes (#137): unlike a
musl stub (silent no-op) or a compiled-out feature (`-ENOSYS`), it takes down
the whole kernel. It already bit once — musl's 3-arg `__setxid()` panicked on
every credential change (`patches/musl/0003`).

The class is **fully auditable offline**: every musl `__syscall*(SYS_x, …)` site
has a static arg count, and every kernel syscall has a declared arity. Extract
both, diff, report mismatches — catching the whole latent set in one run with
zero boots.

## Run

```sh
scripts/linux-audit/fetch-trees.sh          # pinned musl + kernel clones + pc patches -> .trees/
bun scripts/linux-audit/syscall-arity.mjs   # the cross-check; exit 1 on an active mismatch
```

`fetch-trees.sh` mirrors `vendor/linux-wasm/build.sh`'s fetch+patch steps (same
pinned SHAs) into `.trees/` (gitignored). Point at existing trees with
`MUSL_SRC=… KERNEL_SRC=… bun syscall-arity.mjs`.

## Output buckets

- **ACTIVE MISMATCHES** — syscall is compiled in; the call site arity ≠ kernel
  arity → reachable kernel panic. Fix the musl site (pad/dispatch to the
  kernel's arity, à la `patches/musl/0003`) or, if the guest can't reach it,
  add it to the script's `ALLOWLIST` with a justifying comment.
- **COND_SYSCALL mismatches** — entry is `COND_SYSCALL`-gated and currently
  compiled out, so it's `-ENOSYS` today (safe) — but enabling the controlling
  `CONFIG` *without also fixing the musl arity* turns it into a panic. (e.g.
  `membarrier`, which #137 flags for future language runtimes.)
- **64-bit-param**, **time32 / not-wired / no-number** — informational: either
  safe `-ENOSYS` (Class 2) or dead `#ifdef` code on wasm, with the reasoning
  in the bucket header.
- **dynamic-nr sites** — wrappers whose syscall nr isn't a `SYS_` literal
  (`setxid` dispatch, the public `syscall()`); arity can't be read statically,
  so they're listed for manual review. The harness's `syscall()` is already
  arity-correct (explicit count param); `setxid` is fixed by `0003`.

## Confirming a finding in-guest

A static mismatch is a *candidate* — confirm (or refute) it with a real boot,
since clone/exec/exit-family syscalls are threaded through the host and don't
take the plain typed-table path (so e.g. `fork`'s 2-arg `clone` is safe and is
allowlisted):

```sh
PROBE_CMDS='<repro cmd>' bun scripts/linux-demo/probe.mjs   # panic => exit 2
```

A trap shows as `Kernel panic … Aiee` with a `function signature mismatch` at
`__wasm_syscall_N` in the browser console. `scripts/linux-demo/applet-sweep.mjs`
runs the whole BusyBox applet set this way in one boot (the runtime companion
to this static audit).

## Findings record

The first run of this audit (2026-06-11) found 5 active mismatches — including
a **confirmed, reachable** panic: musl's stdio append mode (`fopen(…, "a")` /
`__fdopen`'s `F_GETFL`/`F_SETFL`) issued a 2-arg `fcntl` against the kernel's
3-arg `sys_fcntl64`; `awk 'BEGIN{print "x" >> "/tmp/a"}'` panicked the kernel.
All five are fixed by `vendor/linux-wasm/patches/musl/0004` (rebuilt into the
initramfs via the `linux-wasm-userspace` workflow; the awk repro and the full
397-applet sweep verified green afterwards), so a clean tree now audits to
**zero active mismatches**. Two COND_SYSCALL-gated
mismatches (`membarrier@2`, `fanotify_mark@6`) remain flagged: ENOSYS today,
panic if their CONFIG is enabled without fixing the musl side (`fanotify_mark`
also needs a `sys_wasm32_*` split for its raw u64 mask). Details in
`docs/linux.md` → "Known guest gaps".
