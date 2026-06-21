# Wayland Phase 0 — Kernel-Primitive Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Revised 2026-06-18** after the linux-wasm refactor landed (pc #237/#238/#239, nix-wasm runtime extraction #5/#6): the guest + JS runtime are now a self-contained `runtime/` package in nix-wasm with a **browser-free Node harness** (`bootNode`). Phase 0 therefore lives **entirely in nix-wasm** (build + run); the only pc change is docs. The earlier Playwright/`scripts/linux-demo` loop is gone.

**Goal:** Prove (and kernel-patch into existence where missing) the three guest-kernel primitives a native Wayland client needs — `AF_UNIX` sockets, `SCM_RIGHTS` fd-passing, and nommu `MAP_SHARED` file mmap — on the wasm32 NOMMU Linux guest, before any virtio/Greenfield work.

**Architecture:** Small standalone C probes are cross-compiled to the guest via the `nix-wasm` `cross` stdenv, baked into the guest initramfs, and run inside the booted kernel headless from Node via the runtime package's `bootNode({ nix:false })` (busybox-only boot — no `/nix` needed). Each probe prints one `RESULT <name> PASS|FAIL …` line to the hvc console; the runner greps them. Most probes are single-process (using `socketpair`, two `mmap`s of one fd) so they exercise the exact kernel code paths without `fork`/`posix_spawn` (which this NOMMU guest does not support); one cross-process probe uses the shell to spawn a pair.

**Tech Stack:** Nix flakes (`nix-wasm` repo), `cross.stdenv` wasm32 cross-compiler (clang-21 + flag-filtered wasm-ld), the joelseverin wasm Linux kernel (`ARCH=wasm`, `wasm32_nommu_defconfig`), the nix-wasm `runtime/` package (`bootNode` over `worker_threads`, Node ≥ current), C (musl).

## Global Constraints

- **One repo for the work: `~/Code/nix-wasm`.** Probes, kernel config, and the Node runner all live there. The only pc change is docs (`docs/superpowers/specs/…findings.md` + the spec update) in Task 7. Stage files explicitly per repo (NEVER `git add -A`/`commit -a` — pc rule; nix-wasm same discipline).
- **PRIME DIRECTIVE (nix-wasm):** no shortcuts/hacks/stubs; every artifact a reproducible Nix derivation; fix kernel source/config, never a package-private workaround.
- **The local nix-wasm checkout must be on `origin/master`** (it carries the `runtime/` package + Node harness). The local tree is currently behind, with uncommitted wayland WIP (`wl-eyes.nix`, `wayland-smoke.nix`, `patches/libffi/`, modified `flake.nix`/`deps-overlay.nix`/`CLAUDE.md`). Reconciling that WIP onto the refactored master is a prerequisite (Task 0) and is Eric's call where it conflicts — do not force-merge.
- **Guest programs MUST define `main(int argc, char **argv)`** — `main(void)` takes a broken crt path (no TLS init) and SIGILLs at startup.
- **No `fork`/`vfork`/stock `posix_spawn` in guest C** — a fresh wasm instance can't resume a parent mid-function. Single-process probes only, except the one cross-process probe which is spawned by the guest **shell** (`&`).
- **Boot is busybox-only (`bootNode({ nix:false })`)** — needs only `vmlinux.wasm` + `initramfs.cpio.gz` in the `LINUX_WASM_ARTIFACTS` dir. The `/init` drops to `/bin/sh` when `/nix` is absent (verified), so probes baked into the initramfs at `/bin/t_*` run directly. Boots cost ~30–90 s; the suite runs in ONE boot. Runner exit `2` = boot panic (`KERNEL_PANIC`) = inconclusive (re-run), not failure.
- **Nix builds run as root via sudo, one invocation per command** (a piped sudo password is lost into `$(…)` subshells). Use `echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build …` per call and `--out-link <path>` (never `cp $(sudo nix build …)/…`). **Local sudo password is `password`.**
- **aarch64 cache caveat:** the toolchain (clang-21, musl, sysroot) and the patched kernel LLVM are already built/cached locally; `.#phase0-tests`/`.#wasm-initramfs` build in seconds and `.#kernel` rebuilds the kernel only (~minutes), not LLVM (~1–2 h). If a build unexpectedly starts compiling LLVM from source, STOP and confirm with Eric (do not kill a running LLVM build).
- **`/tmp` is a small tmpfs** on the host — the artifacts staged there (~7 MB) and the probes (a few KB) are fine; never write large files there.

---

### Task 0: Prerequisites — sync the runtime package + confirm the boot loop

Get the local nix-wasm onto the refactored master and prove `bootNode` boots before writing any probe.

**Files:** none created — environment/state only.

- [ ] **Step 1: Inspect state and sync to origin/master**

```bash
cd ~/Code/nix-wasm
git fetch origin
git status -sb        # note the uncommitted wayland WIP (wl-eyes.nix, etc.)
git log --oneline origin/master -5   # confirm the runtime extraction (#5/#6) is here
```
Reconcile the local WIP onto `origin/master` (Eric drives this if there are conflicts — e.g. stash/rebase the wayland WIP). The end state needed: `runtime/` exists, `flake.nix` has the `wlEyes` wiring, and `git status` is understood.

- [ ] **Step 2: Confirm the runtime package + Node harness are present**

```bash
cd ~/Code/nix-wasm
ls runtime/node/boot-node.mjs runtime/index.js   # both must exist
```
Expected: both paths listed (no error).

- [ ] **Step 3: Build the current kernel + initramfs and smoke the Node boot (busybox-only)**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#kernel --out-link /tmp/p0-kernel
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
mkdir -p /tmp/p0-art
cp -L /tmp/p0-kernel/vmlinux.wasm        /tmp/p0-art/vmlinux.wasm
cp -L /tmp/p0-initrd/initramfs.cpio.gz   /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
node -e "import('./node/boot-node.mjs').then(async ({bootNode})=>{const s=await bootNode({nix:false});const ok=await s.waitForPrompt(90000).catch(e=>e.message);console.log('prompt:',ok);console.log(s.snapshot().slice(-300));s.kill();process.exit(ok===true?0:1)})" 2>&1 | tail -20
```
Set `LINUX_WASM_ARTIFACTS` if `bootNode` doesn't default to `/tmp/p0-art`:
```bash
LINUX_WASM_ARTIFACTS=/tmp/p0-art node -e "…"   # same one-liner
```
Expected: `prompt: true` and a `/ #`-style shell prompt in the tail. (If `KERNEL_PANIC`/inconclusive, re-run once. If the runtime needs deps, `cd runtime && npm i` or `bun install` first.)

---

### Task 1: Phase 0 probe scaffolding + Node runner + CONFIG_UNIX (AF_UNIX availability)

Stand up the probe derivation, the `bootNode`-based runner, and prove the first primitive: `socket(AF_UNIX,…)` fails until `CONFIG_UNIX` is enabled, then passes.

**Files:**
- Create: `~/Code/nix-wasm/phase0-tests/Makefile`
- Create: `~/Code/nix-wasm/phase0-tests/t_afsock.c`
- Create: `~/Code/nix-wasm/phase0-tests.nix`
- Modify: `~/Code/nix-wasm/userspace/initramfs.nix` (add `phase0` input; copy its `/bin/*`)
- Modify: `~/Code/nix-wasm/flake.nix` (wire `phase0Tests`; pass to initramfs; register `phase0-tests`)
- Modify: `~/Code/nix-wasm/kernel.nix` (add `--enable CONFIG_UNIX`)
- Create: `~/Code/nix-wasm/runtime/node/phase0.mjs` (the runner)

**Interfaces:**
- Produces: `.#phase0-tests` → `$out/bin/t_*`; `.#wasm-initramfs` now contains `/bin/t_*`; `runtime/node/phase0.mjs` (reads `P0_NAMES`, default all six probe names; greps `RESULT <name> PASS`; exit 0/1/2).
- Consumes (later tasks): drop a `phase0-tests/<name>.c` (the Makefile globs `*.c`), rebuild `.#wasm-initramfs`, restage `/tmp/p0-art`, run `phase0.mjs` with `P0_NAMES` including the new name.

- [ ] **Step 1: Write the probe Makefile** (globs sources so later tasks just drop a `.c`)

`~/Code/nix-wasm/phase0-tests/Makefile`:
```make
CC ?= cc
CFLAGS ?= -O2 -Wall -Wextra -Wno-unused-parameter
SRCS = $(wildcard *.c)
BINS = $(SRCS:.c=)

all: $(BINS)

%: %.c
	$(CC) $(CFLAGS) -o $@ $<

clean:
	rm -f $(BINS)

.PHONY: all clean
```

- [ ] **Step 2: Write the failing test (t_afsock.c)**

`~/Code/nix-wasm/phase0-tests/t_afsock.c`:
```c
#include <stdio.h>
#include <errno.h>
#include <unistd.h>
#include <sys/socket.h>

int main(int argc, char **argv) {
	int fd = socket(AF_UNIX, SOCK_STREAM, 0);
	if (fd < 0) {
		printf("RESULT t_afsock FAIL socket=%d errno=%d\n", fd, errno);
		fflush(stdout);
		return 1;
	}
	close(fd);
	printf("RESULT t_afsock PASS\n");
	fflush(stdout);
	return 0;
}
```

- [ ] **Step 3: Write the probe derivation**

`~/Code/nix-wasm/phase0-tests.nix`:
```nix
# Phase 0 kernel-primitive probes — small standalone C programs cross-built to
# the wasm32 guest. Each prints one `RESULT <name> PASS|FAIL …` line. The
# Makefile globs *.c, so adding a probe is just dropping a .c here.
{ cross, src }:
cross.stdenv.mkDerivation {
  pname = "phase0-tests";
  version = "0.1.0";
  inherit src;
  installPhase = ''
    runHook preInstall
    mkdir -p $out/bin
    for c in *.c; do
      b="''${c%.c}"
      install -Dm755 "$b" "$out/bin/$b"
    done
    runHook postInstall
  '';
}
```

- [ ] **Step 4: Wire the derivation into the flake + initramfs**

In `~/Code/nix-wasm/userspace/initramfs.nix`, change the function head and add the copy. Head:
```nix
{ pkgs, busybox, init, phase0 ? null }:
```
Immediately after the `cp -a ${busybox}/bin/. "$root/bin/"` line, add:
```nix
    ${if phase0 != null then ''cp ${phase0}/bin/. "$root/bin/" -r'' else ""}
```

In `~/Code/nix-wasm/flake.nix`, in the `let` block right after the `wlEyes = …;` binding, add:
```nix
      phase0Tests = import ./phase0-tests.nix {
        inherit cross;
        src = ./phase0-tests;
      };
```
Change the `wasmInitramfs` binding to pass it:
```nix
      wasmInitramfs = import ./userspace/initramfs.nix {
        inherit pkgs; busybox = wasmBusybox; init = wasmBootstrap; phase0 = phase0Tests;
      };
```
In `packages.${system}` (near `wl-eyes = wlEyes;`), register:
```nix
        phase0-tests = phase0Tests;
```
(If the post-refactor `flake.nix` has no `wlEyes` binding yet, place `phase0Tests` next to the other guest-app `let` bindings and register it the same way.)

- [ ] **Step 5: Build the probes and verify the wasm binary exists**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#phase0-tests --out-link /tmp/p0-tests
file /tmp/p0-tests/bin/t_afsock
```
Expected: `/tmp/p0-tests/bin/t_afsock: WebAssembly (wasm) binary module …`

- [ ] **Step 6: Write the Node runner (phase0.mjs)**

`~/Code/nix-wasm/runtime/node/phase0.mjs`:
```js
// phase0.mjs — Wayland Phase 0 kernel-primitive spike runner. Boots the guest
// busybox-only (nix:false) via bootNode, runs the probes baked into the
// initramfs at /bin/t_*, and greps `RESULT <name> PASS` markers off console 0.
// Single-process probes run on one ';'-joined line; the cross-process probe is
// a shell-spawned pair. Exit 2 = boot panic (inconclusive, re-run).
//   LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock' node node/phase0.mjs
import { bootNode } from "./boot-node.mjs";

const names = (process.env.P0_NAMES || "t_afsock t_afunix t_scm t_mapself t_combined t_mapx")
  .split(/\s+/)
  .filter(Boolean);

const s = await bootNode({ nix: false });
let pass = true;
try {
  let reached;
  try {
    reached = await s.waitForPrompt(90000);
  } catch (e) {
    if (e.message === "KERNEL_PANIC") { console.log("[phase0] INCONCLUSIVE — kernel panic on boot; re-run"); s.kill(); process.exit(2); }
    throw e;
  }
  if (!reached) { console.log("[phase0] no prompt\n" + s.snapshot().slice(-800)); s.kill(); process.exit(1); }

  const single = names.filter((n) => n !== "t_mapx");
  if (single.length) {
    s.send(single.map((n) => `/bin/${n}`).join("; ") + "\n");
    await s.waitForOutput(new RegExp("RESULT " + single[single.length - 1] + " (PASS|FAIL)"), 20000);
  }
  if (names.includes("t_mapx")) {
    s.send("/bin/t_mapx srv & sleep 1; /bin/t_mapx cli; wait\n");
    await s.waitForOutput(/RESULT t_mapx (PASS|FAIL)/, 15000);
  }

  const out = s.snapshot();
  if (/panic|Aiee/i.test(out)) { console.log("[phase0] TRAP\n" + out.slice(-1200)); s.kill(); process.exit(2); }
  for (const n of names) {
    if (new RegExp("RESULT " + n + " PASS").test(out)) console.log("  ok   " + n);
    else { const m = out.match(new RegExp("RESULT " + n + " FAIL[^\\n]*")); console.log("  FAIL " + n + (m ? "  (" + m[0] + ")" : "  (no RESULT line)")); pass = false; }
  }
  if (!pass) console.log("\n--- transcript tail ---\n" + out.slice(-1400));
} finally {
  s.kill();
}
console.log("\n[phase0] " + (pass ? "PASS" : "FAIL") + " — kernel-primitive spike");
process.exit(pass ? 0 : 1);
```

- [ ] **Step 7: Build initramfs WITHOUT CONFIG_UNIX yet, stage artifacts, run → expect FAIL**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#kernel --out-link /tmp/p0-kernel
mkdir -p /tmp/p0-art
cp -L /tmp/p0-kernel/vmlinux.wasm      /tmp/p0-art/vmlinux.wasm
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock' node node/phase0.mjs; echo "exit=$?"
```
Expected: `FAIL t_afsock (RESULT t_afsock FAIL socket=-1 errno=97)` (97 = EAFNOSUPPORT — AF_UNIX not compiled), `[phase0] FAIL`, `exit=1`.
(If `exit=2`, re-run. If the probe never appears, confirm it's in the initramfs: boot via `bootNode({nix:false})` and `s.send("ls -l /bin/t_afsock\n")`.)

- [ ] **Step 8: Enable CONFIG_UNIX in the kernel**

In `~/Code/nix-wasm/kernel.nix`, in the `bash ./scripts/config` block (the `--enable CONFIG_…` list), add `CONFIG_UNIX` to the first line:
```nix
      --enable CONFIG_NET --enable CONFIG_UNIX --enable CONFIG_NET_9P --enable CONFIG_NET_9P_CB --enable CONFIG_9P_FS \
```

- [ ] **Step 9: Rebuild the kernel, re-stage, run → expect PASS**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#kernel --out-link /tmp/p0-kernel
cp -L /tmp/p0-kernel/vmlinux.wasm /tmp/p0-art/vmlinux.wasm
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock' node node/phase0.mjs; echo "exit=$?"
```
Expected: `ok   t_afsock`, `[phase0] PASS`, `exit=0`.

- [ ] **Step 10: Commit (nix-wasm)**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/Makefile phase0-tests/t_afsock.c phase0-tests.nix userspace/initramfs.nix flake.nix kernel.nix runtime/node/phase0.mjs
git commit -m "wayland-phase0: probe scaffolding + Node runner + CONFIG_UNIX (AF_UNIX socket)"
```

---

### Task 2: AF_UNIX data path (socketpair round-trip)

**Files:** Create `~/Code/nix-wasm/phase0-tests/t_afunix.c`

**Interfaces:** Consumes Task 1 scaffolding. Adds `/bin/t_afunix`.

- [ ] **Step 1: Write the test (t_afunix.c)**

`~/Code/nix-wasm/phase0-tests/t_afunix.c`:
```c
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <sys/socket.h>

int main(int argc, char **argv) {
	int sv[2];
	if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0) { printf("RESULT t_afunix FAIL socketpair errno=%d\n", errno); fflush(stdout); return 1; }
	if (write(sv[0], "ping", 4) != 4) { printf("RESULT t_afunix FAIL write errno=%d\n", errno); fflush(stdout); return 1; }
	char buf[8] = {0};
	if (read(sv[1], buf, sizeof buf) != 4 || memcmp(buf, "ping", 4)) { printf("RESULT t_afunix FAIL read buf=%s\n", buf); fflush(stdout); return 1; }
	if (write(sv[1], "pong", 4) != 4) { printf("RESULT t_afunix FAIL write2 errno=%d\n", errno); fflush(stdout); return 1; }
	memset(buf, 0, sizeof buf);
	if (read(sv[0], buf, sizeof buf) != 4 || memcmp(buf, "pong", 4)) { printf("RESULT t_afunix FAIL read2 buf=%s\n", buf); fflush(stdout); return 1; }
	printf("RESULT t_afunix PASS\n"); fflush(stdout); return 0;
}
```

- [ ] **Step 2: Rebuild initramfs, restage, run → expect PASS**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock t_afunix' node node/phase0.mjs; echo "exit=$?"
```
Expected: `ok t_afsock`, `ok t_afunix`, `[phase0] PASS`, `exit=0`.
(If `t_afunix` FAILs on socketpair/read errno, inspect `net/unix/af_unix.c` `unix_stream_*`; a kernel fix becomes part of this task. `exit=2` → re-run first.)

- [ ] **Step 3: Commit**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/t_afunix.c
git commit -m "wayland-phase0: AF_UNIX socketpair data-path probe"
```

---

### Task 3: SCM_RIGHTS fd-passing (over a socketpair, one process)

**Files:** Create `~/Code/nix-wasm/phase0-tests/t_scm.c`

**Interfaces:** Consumes Task 1 scaffolding. Adds `/bin/t_scm`. Exercises `net/core/scm.c` + `af_unix` cmsg: send a real fd via `SCM_RIGHTS`, receive it as a new fd, read through it.

- [ ] **Step 1: Write the test (t_scm.c)**

`~/Code/nix-wasm/phase0-tests/t_scm.c`:
```c
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <stdlib.h>
#include <sys/socket.h>

int main(int argc, char **argv) {
	int sv[2];
	if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0) { printf("RESULT t_scm FAIL socketpair errno=%d\n", errno); fflush(stdout); return 1; }

	char path[] = "/tmp/t_scm_XXXXXX";
	int fd = mkstemp(path);
	if (fd < 0) { printf("RESULT t_scm FAIL mkstemp errno=%d\n", errno); fflush(stdout); return 1; }
	unlink(path);
	if (write(fd, "SCMOK", 5) != 5) { printf("RESULT t_scm FAIL seedwrite errno=%d\n", errno); fflush(stdout); return 1; }

	char d = 'x';
	struct iovec iov = { .iov_base = &d, .iov_len = 1 };
	char cb[CMSG_SPACE(sizeof(int))]; memset(cb, 0, sizeof cb);
	struct msghdr mh = {0};
	mh.msg_iov = &iov; mh.msg_iovlen = 1; mh.msg_control = cb; mh.msg_controllen = sizeof cb;
	struct cmsghdr *cm = CMSG_FIRSTHDR(&mh);
	cm->cmsg_level = SOL_SOCKET; cm->cmsg_type = SCM_RIGHTS; cm->cmsg_len = CMSG_LEN(sizeof(int));
	memcpy(CMSG_DATA(cm), &fd, sizeof(int));
	if (sendmsg(sv[0], &mh, 0) < 0) { printf("RESULT t_scm FAIL sendmsg errno=%d\n", errno); fflush(stdout); return 1; }

	char rd; struct iovec riov = { .iov_base = &rd, .iov_len = 1 };
	char rcb[CMSG_SPACE(sizeof(int))]; memset(rcb, 0, sizeof rcb);
	struct msghdr rmh = {0};
	rmh.msg_iov = &riov; rmh.msg_iovlen = 1; rmh.msg_control = rcb; rmh.msg_controllen = sizeof rcb;
	if (recvmsg(sv[1], &rmh, 0) < 0) { printf("RESULT t_scm FAIL recvmsg errno=%d\n", errno); fflush(stdout); return 1; }
	struct cmsghdr *rcm = CMSG_FIRSTHDR(&rmh);
	if (!rcm || rcm->cmsg_type != SCM_RIGHTS) { printf("RESULT t_scm FAIL no-cmsg\n"); fflush(stdout); return 1; }
	int rfd; memcpy(&rfd, CMSG_DATA(rcm), sizeof(int));
	if (rfd < 0) { printf("RESULT t_scm FAIL rfd=%d\n", rfd); fflush(stdout); return 1; }

	char vbuf[8] = {0};
	if (lseek(rfd, 0, SEEK_SET) < 0) { printf("RESULT t_scm FAIL lseek errno=%d\n", errno); fflush(stdout); return 1; }
	if (read(rfd, vbuf, 5) != 5 || memcmp(vbuf, "SCMOK", 5)) { printf("RESULT t_scm FAIL read buf=%s\n", vbuf); fflush(stdout); return 1; }
	printf("RESULT t_scm PASS\n"); fflush(stdout); return 0;
}
```

- [ ] **Step 2: Rebuild initramfs, restage, run → expect PASS**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock t_afunix t_scm' node node/phase0.mjs; echo "exit=$?"
```
Expected: `ok t_afsock`, `ok t_afunix`, `ok t_scm`, `[phase0] PASS`, `exit=0`.
(If `t_scm` FAILs at `recvmsg`/`no-cmsg`/`rfd`, the SCM fd-install path needs work — inspect `scm_detach`/`__scm_install_fd` + the guest fd-table install; a kernel fix becomes part of this task.)

- [ ] **Step 3: Commit**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/t_scm.c
git commit -m "wayland-phase0: SCM_RIGHTS fd-passing probe"
```

---

### Task 4: MAP_SHARED file mmap coherence (the nommu risk)

The decisive primitive. Two `MAP_SHARED` mmaps of one ramfs file must alias the same pages. Most likely place for a kernel patch.

**Files:**
- Create: `~/Code/nix-wasm/phase0-tests/t_mapself.c`
- Possibly modify: `~/Code/nix-wasm/kernel.nix` and/or a new `~/Code/nix-wasm/patches/kernel/00NN-*.patch` (only if the probe fails — discovered, see Step 3).

**Interfaces:** Consumes Task 1 scaffolding. Adds `/bin/t_mapself`. Proves the kernel backs `MAP_SHARED` of a file with shared pages (not a private copy) on NOMMU.

- [ ] **Step 1: Write the test (t_mapself.c)**

`~/Code/nix-wasm/phase0-tests/t_mapself.c`:
```c
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <stdlib.h>
#include <sys/mman.h>

int main(int argc, char **argv) {
	char path[] = "/tmp/t_map_XXXXXX";
	int fd = mkstemp(path);
	if (fd < 0) { printf("RESULT t_mapself FAIL mkstemp errno=%d\n", errno); fflush(stdout); return 1; }
	unlink(path);
	size_t sz = 4096;
	if (ftruncate(fd, sz) < 0) { printf("RESULT t_mapself FAIL ftruncate errno=%d\n", errno); fflush(stdout); return 1; }

	char *a = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	if (a == MAP_FAILED) { printf("RESULT t_mapself FAIL mmap-a errno=%d\n", errno); fflush(stdout); return 1; }
	char *b = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	if (b == MAP_FAILED) { printf("RESULT t_mapself FAIL mmap-b errno=%d\n", errno); fflush(stdout); return 1; }
	if (a == b) { printf("RESULT t_mapself FAIL same-addr (mappings not distinct)\n"); fflush(stdout); return 1; }

	memcpy(a, "SHARED42", 8);
	if (memcmp(b, "SHARED42", 8) != 0) { printf("RESULT t_mapself FAIL not-coherent b=%.8s\n", b); fflush(stdout); return 1; }
	memcpy(b, "REVERSE7", 8);
	if (memcmp(a, "REVERSE7", 8) != 0) { printf("RESULT t_mapself FAIL not-coherent-rev a=%.8s\n", a); fflush(stdout); return 1; }
	printf("RESULT t_mapself PASS\n"); fflush(stdout); return 0;
}
```

- [ ] **Step 2: Rebuild initramfs, restage, run**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_mapself' node node/phase0.mjs; echo "exit=$?"
```
Record the exact outcome — one of:
- **PASS** (`ok t_mapself`): works as-is — skip Step 3, go to Step 4.
- **FAIL `mmap-a`/`mmap-b errno=…`**: the syscall is rejected (likely `ENODEV`/`EINVAL` — NOMMU shared file mmap unsupported by ramfs).
- **FAIL `not-coherent`**: mmap returned distinct private copies (NOMMU read-in fallback) — the harder case.
- **`exit=2`/trap**: re-run once; if persistent, diagnose via the panic/transcript tail.

- [ ] **Step 3: (Only if Step 2 failed) Diagnose and apply the minimal kernel fix**

The spike's core investigation. The fix is discovered, not pre-known:
1. Re-run capturing kernel logs by adding `dmesg` to the line:
   `LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_SINGLE_OVERRIDE=1 node -e "import('./node/boot-node.mjs').then(async({bootNode})=>{const s=await bootNode({nix:false});await s.waitForPrompt(90000);s.send('/bin/t_mapself; dmesg | tail -40\n');await new Promise(r=>setTimeout(r,4000));console.log(s.snapshot().slice(-2000));s.kill()})"`
2. Inspect the NOMMU mmap path (`KSRC=$(readlink -f ~/Code/nix-wasm/result)` — the kernel source):
   - `"$KSRC/mm/nommu.c"` — `do_mmap`, `validate_mmap_request` (the `MAP_SHARED` + `NOMMU_MAP_*` capability checks), `do_mmap_shared_file`.
   - `"$KSRC/fs/ramfs/file-nommu.c"` — `ramfs_nommu_get_unmapped_area` / `mmap_capabilities` (does ramfs advertise `NOMMU_MAP_DIRECT` so a shared mapping points at the page-cache pages?).
   - `"$KSRC/arch/wasm/"` for any arch mmap hook.
3. Most likely fixes, in order:
   - **Config** (a missing `CONFIG_*` so the backing fs advertises direct mmap) — add via `kernel.nix`'s `scripts/config` block, same mechanism as `CONFIG_UNIX`.
   - **A backing fs that supports NOMMU shared mmap** — if ramfs `/tmp` can't, investigate whether `EXPERT` lets `CONFIG_SHMEM`/`CONFIG_TMPFS` on for wasm (kernel.nix notes they're currently dropped on NOMMU), and point probes at a fs that does.
   - **Source patch** — a small `mm/nommu.c` / `fs/ramfs/file-nommu.c` change so a shared file mapping aliases the page-cache pages. Capture as `patches/kernel/00NN-wasm-<desc>.patch` and add to the `patches` list in `kernel.nix` (clean source → apply existing patches → edit → `git diff <file>` → `git apply --check`).
4. After any change: rebuild `.#kernel`, `cp -L /tmp/p0-kernel/vmlinux.wasm /tmp/p0-art/vmlinux.wasm`, re-run Step 2's command. Iterate until `ok t_mapself`.
5. If genuinely **"cannot work on NOMMU with stock semantics"** after honest effort: STOP and report to Eric with evidence — it shifts the buffer strategy (spec decision #5 already routes buffers through virtio regions; the per-process-memory `mmu-fork` branch may also bear on it). Do not stub it.

- [ ] **Step 4: Re-run the suite so far → expect all PASS**

```bash
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock t_afunix t_scm t_mapself' node node/phase0.mjs; echo "exit=$?"
```
Expected: all `ok`, `[phase0] PASS`, `exit=0`.

- [ ] **Step 5: Commit (include any kernel patch/config)**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/t_mapself.c
# also stage kernel.nix and/or patches/kernel/00NN-*.patch IF Step 3 changed them
git commit -m "wayland-phase0: MAP_SHARED file-mmap coherence probe (+ nommu fix if needed)"
```

---

### Task 5: Combined wl-shaped rehearsal (shm pool + SCM_RIGHTS + reader)

Stitch the primitives into the real path's shape: a client draws into an `mmap(MAP_SHARED)` shm pool, passes the pool fd via `SCM_RIGHTS`, and a "compositor" maps the **same** fd and reads the pixels back.

**Files:** Create `~/Code/nix-wasm/phase0-tests/t_combined.c`

**Interfaces:** Consumes Tasks 3 + 4 primitives. Adds `/bin/t_combined`. Single-process proof of the wl_shm + buffer-fd-pass + zero-copy-read path.

- [ ] **Step 1: Write the test (t_combined.c)**

`~/Code/nix-wasm/phase0-tests/t_combined.c`:
```c
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <sys/mman.h>

int main(int argc, char **argv) {
	int sv[2];
	if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0) { printf("RESULT t_combined FAIL socketpair errno=%d\n", errno); fflush(stdout); return 1; }

	size_t sz = 64 * 64 * 4; /* a 64x64 XRGB frame */
	char path[] = "/tmp/t_pool_XXXXXX";
	int fd = mkstemp(path);
	if (fd < 0) { printf("RESULT t_combined FAIL mkstemp errno=%d\n", errno); fflush(stdout); return 1; }
	unlink(path);
	if (ftruncate(fd, sz) < 0) { printf("RESULT t_combined FAIL ftruncate errno=%d\n", errno); fflush(stdout); return 1; }
	unsigned *px = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
	if (px == MAP_FAILED) { printf("RESULT t_combined FAIL mmap errno=%d\n", errno); fflush(stdout); return 1; }
	for (size_t i = 0; i < sz / 4; i++) px[i] = 0xFF00FF00u ^ (unsigned)i;

	char d = 'p'; struct iovec iov = { .iov_base = &d, .iov_len = 1 };
	char cb[CMSG_SPACE(sizeof(int))]; memset(cb, 0, sizeof cb);
	struct msghdr mh = {0};
	mh.msg_iov = &iov; mh.msg_iovlen = 1; mh.msg_control = cb; mh.msg_controllen = sizeof cb;
	struct cmsghdr *cm = CMSG_FIRSTHDR(&mh);
	cm->cmsg_level = SOL_SOCKET; cm->cmsg_type = SCM_RIGHTS; cm->cmsg_len = CMSG_LEN(sizeof(int));
	memcpy(CMSG_DATA(cm), &fd, sizeof(int));
	if (sendmsg(sv[0], &mh, 0) < 0) { printf("RESULT t_combined FAIL sendmsg errno=%d\n", errno); fflush(stdout); return 1; }

	char rd; struct iovec riov = { .iov_base = &rd, .iov_len = 1 };
	char rcb[CMSG_SPACE(sizeof(int))]; memset(rcb, 0, sizeof rcb);
	struct msghdr rmh = {0};
	rmh.msg_iov = &riov; rmh.msg_iovlen = 1; rmh.msg_control = rcb; rmh.msg_controllen = sizeof rcb;
	if (recvmsg(sv[1], &rmh, 0) < 0) { printf("RESULT t_combined FAIL recvmsg errno=%d\n", errno); fflush(stdout); return 1; }
	struct cmsghdr *rcm = CMSG_FIRSTHDR(&rmh);
	if (!rcm || rcm->cmsg_type != SCM_RIGHTS) { printf("RESULT t_combined FAIL no-cmsg\n"); fflush(stdout); return 1; }
	int rfd; memcpy(&rfd, CMSG_DATA(rcm), sizeof(int));
	unsigned *rpx = mmap(NULL, sz, PROT_READ, MAP_SHARED, rfd, 0);
	if (rpx == MAP_FAILED) { printf("RESULT t_combined FAIL comp-mmap errno=%d\n", errno); fflush(stdout); return 1; }
	for (size_t i = 0; i < sz / 4; i++) {
		if (rpx[i] != (0xFF00FF00u ^ (unsigned)i)) { printf("RESULT t_combined FAIL pixel-mismatch@%zu\n", i); fflush(stdout); return 1; }
	}
	printf("RESULT t_combined PASS\n"); fflush(stdout); return 0;
}
```

- [ ] **Step 2: Rebuild initramfs, restage, run → expect PASS**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art P0_NAMES='t_afsock t_afunix t_scm t_mapself t_combined' node node/phase0.mjs; echo "exit=$?"
```
Expected: all five `ok`, `[phase0] PASS`, `exit=0`.

- [ ] **Step 3: Commit**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/t_combined.c
git commit -m "wayland-phase0: combined shm-pool + SCM_RIGHTS reader probe"
```

---

### Task 6: Cross-process MAP_SHARED (shell-spawned pair)

The one genuinely cross-process probe — a shell-spawned server + client share a ramfs file via `MAP_SHARED` and exchange writes both directions.

**Files:** Create `~/Code/nix-wasm/phase0-tests/t_mapx.c`

**Interfaces:** Consumes Task 4 + the guest shell's `&` spawn. Adds `/bin/t_mapx` (role via `argv[1]` = `srv`|`cli`; the `srv` role prints the `RESULT t_mapx …` line).

- [ ] **Step 1: Write the test (t_mapx.c)**

`~/Code/nix-wasm/phase0-tests/t_mapx.c`:
```c
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#include <sys/mman.h>

#define PATH "/tmp/t_mapx.bin"
#define SZ 4096

static void msleep(int ms) { struct timespec ts = { ms / 1000, (long)(ms % 1000) * 1000000L }; nanosleep(&ts, 0); }

int main(int argc, char **argv) {
	if (argc < 2) { printf("RESULT t_mapx FAIL no-role\n"); fflush(stdout); return 1; }

	if (!strcmp(argv[1], "srv")) {
		int fd = open(PATH, O_RDWR | O_CREAT | O_TRUNC, 0600);
		if (fd < 0) { printf("RESULT t_mapx FAIL srv-open errno=%d\n", errno); fflush(stdout); return 1; }
		if (ftruncate(fd, SZ) < 0) { printf("RESULT t_mapx FAIL srv-trunc errno=%d\n", errno); fflush(stdout); return 1; }
		char *m = mmap(NULL, SZ, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
		if (m == MAP_FAILED) { printf("RESULT t_mapx FAIL srv-mmap errno=%d\n", errno); fflush(stdout); return 1; }
		memcpy(m, "PARENT01", 8);
		for (int i = 0; i < 60; i++) {
			if (!memcmp(m + 16, "CHILDOK!", 8)) { printf("RESULT t_mapx PASS\n"); fflush(stdout); return 0; }
			if (!memcmp(m + 16, "CHILDBAD", 8)) { printf("RESULT t_mapx FAIL child-saw-wrong-parent-data\n"); fflush(stdout); return 1; }
			msleep(100);
		}
		printf("RESULT t_mapx FAIL timeout (child write not visible to parent)\n"); fflush(stdout); return 1;
	}

	/* cli */
	int fd = -1;
	for (int i = 0; i < 60 && fd < 0; i++) { fd = open(PATH, O_RDWR); if (fd < 0) msleep(50); }
	if (fd < 0) { printf("t_mapx cli open-fail errno=%d\n", errno); fflush(stdout); return 1; }
	char *m = MAP_FAILED;
	for (int i = 0; i < 60 && m == MAP_FAILED; i++) { m = mmap(NULL, SZ, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); if (m == MAP_FAILED) msleep(50); }
	if (m == MAP_FAILED) { printf("t_mapx cli mmap-fail errno=%d\n", errno); fflush(stdout); return 1; }
	for (int i = 0; i < 60; i++) { if (!memcmp(m, "PARENT01", 8)) break; msleep(50); }
	memcpy(m + 16, memcmp(m, "PARENT01", 8) == 0 ? "CHILDOK!" : "CHILDBAD", 8);
	return 0;
}
```

- [ ] **Step 2: Rebuild initramfs, restage, run the FULL suite → expect PASS**

```bash
cd ~/Code/nix-wasm
export NIX_CONFIG="experimental-features = nix-command flakes"
echo password | sudo -S env NIX_CONFIG="$NIX_CONFIG" nix build .#wasm-initramfs --out-link /tmp/p0-initrd
cp -L /tmp/p0-initrd/initramfs.cpio.gz /tmp/p0-art/initramfs.cpio.gz
cd ~/Code/nix-wasm/runtime
LINUX_WASM_ARTIFACTS=/tmp/p0-art node node/phase0.mjs; echo "exit=$?"
```
Expected: all six `ok`, `[phase0] PASS`, `exit=0`.
(If `t_mapx` FAILs `timeout` while `t_mapself` PASSed, disambiguate cross-process visibility vs. the shell `&` spawn by booting and sending the pair manually + `dmesg`. If the busybox shell can't background-spawn, record it as a finding; cross-process sharing is re-validated for real in Phase 1 via Sommelier, and `t_combined`/`t_mapself` remain the primary gate — don't block Phase 0 on `t_mapx` alone.)

- [ ] **Step 3: Commit**

```bash
cd ~/Code/nix-wasm
git add phase0-tests/t_mapx.c
git commit -m "wayland-phase0: cross-process MAP_SHARED probe (shell-spawned pair)"
```

---

### Task 7: Phase 0 findings report (pc docs)

**Files:**
- Create: `~/Code/pc/docs/superpowers/specs/2026-06-18-wayland-phase0-findings.md`
- Modify: `~/Code/pc/docs/superpowers/specs/2026-06-18-wayland-guest-gui-design.md` (extend "Validated so far")

- [ ] **Step 1: Write the findings report** (fill in the ACTUAL observed results)

`~/Code/pc/docs/superpowers/specs/2026-06-18-wayland-phase0-findings.md`:
```markdown
# Wayland Phase 0 — kernel-primitive spike findings (2026-06-18)

Go/no-go on the three guest-kernel primitives a native Wayland client needs.
Run via nix-wasm `runtime/node/phase0.mjs` (bootNode, busybox-only) against the
nix-wasm-built kernel+initramfs.

| Primitive | Probe | Result | Notes / errno |
|-----------|-------|--------|---------------|
| AF_UNIX socket create | t_afsock | <PASS/FAIL> | needed `CONFIG_UNIX` (was off) |
| AF_UNIX data path | t_afunix | <PASS/FAIL> | socketpair stream r/w both ways |
| SCM_RIGHTS fd pass | t_scm | <PASS/FAIL> | scm.c / af_unix cmsg + fd install |
| MAP_SHARED coherence | t_mapself | <PASS/FAIL> | nommu file mmap aliasing; <patch?> |
| shm+SCM combined | t_combined | <PASS/FAIL> | wl_shm-shaped: pool fd pass + read |
| cross-process MAP_SHARED | t_mapx | <PASS/FAIL/N-A> | shell-spawned pair; <shell &?> |

## Kernel changes applied
- `kernel.nix`: `--enable CONFIG_UNIX`.
- <any patches/kernel/00NN-*.patch + one-line why, or "none">.

## Memory model
- Results observed under the CURRENT single-shared-`WebAssembly.Memory` guest
  (master, not the `mmu-fork` branch). Per design decision #5, buffers will still
  flow through host-visible virtio regions, so the per-process-memory effort does
  not invalidate <…>.

## Verdict
- <GO: all primitives work → proceed to Phase 1 (virtio_wasm + virtio_wl +
  Sommelier)>, or <blockers: …>.
```

- [ ] **Step 2: Extend the design spec's "Validated so far" section**

In `~/Code/pc/docs/superpowers/specs/2026-06-18-wayland-guest-gui-design.md`, under `## Validated so far (2026-06-18)`, append:
```markdown
- **Phase 0 primitives — <GO/blockers>.** AF_UNIX (needed `CONFIG_UNIX`), SCM_RIGHTS,
  and nommu `MAP_SHARED` proven via nix-wasm `runtime/node/phase0.mjs` (browser-free
  bootNode). Details: `docs/superpowers/specs/2026-06-18-wayland-phase0-findings.md`.
```

- [ ] **Step 3: Commit (pc)**

```bash
cd ~/Code/pc
git add docs/superpowers/specs/2026-06-18-wayland-phase0-findings.md docs/superpowers/specs/2026-06-18-wayland-guest-gui-design.md
git commit -m "wayland-phase0: findings report + spec validation update"
```

---

## Self-Review

**Spec coverage (vs the design doc's Phase 0):** the spec lists `t_afunix`, `t_scmrights`, `t_mapshared`, `t_combined`. Covered by `t_afsock`+`t_afunix` (AF_UNIX availability + data path), `t_scm` (SCM_RIGHTS), `t_mapself`+`t_mapx` (MAP_SHARED single/cross-process), `t_combined`. Deliverables (go/no-go report, minimal kernel patches, memory-model note) → Task 7 + Tasks 1/4. Out-of-scope (virtio, Sommelier, Greenfield) correctly absent.

**Placeholder scan:** all C sources, the Nix derivation, the flake/initramfs/kernel edits, and `phase0.mjs` are complete and literal. The only discovered content is Task 4 Step 3 (the nommu mmap fix) — a genuine spike investigation written as a concrete diagnosis procedure (exact files, commands, decision tree), not a fabricated patch. Task 7's report is a fill-in-observed-results template (correct for a findings doc).

**Type/name consistency:** probe names (`t_afsock`, `t_afunix`, `t_scm`, `t_mapself`, `t_combined`, `t_mapx`) are identical across the Makefile glob, the `RESULT` strings, `phase0.mjs` default `P0_NAMES`, the per-task `P0_NAMES`, and the findings table. The build→stage→run command block is repeated verbatim per task. Harness API (`bootNode`, `waitForPrompt`, `waitForOutput`, `snapshot`, `send`, `kill`, `nix:false`, `KERNEL_PANIC`, `LINUX_WASM_ARTIFACTS`) matches `runtime/node/boot-node.mjs` on origin/master. `--out-link` + per-call `sudo -S` honor the global constraints. No copy-into-`pc/vendor` (artifacts via env), so no backup/restore needed.

---

## Execution Handoff

**Plan complete and saved to `docs/superpowers/plans/2026-06-18-wayland-phase0-kernel-primitives.md`. Two execution options:**

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

**Which approach?**
