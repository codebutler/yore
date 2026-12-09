# Debian on unkernel: Implementation Plan

**Issues:** #2616, #2617, #2619 (deferred: #2562, #2559)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Debian on unkernel the default engine of Yore's Linux service, with full parity with today's nix-wasm integrations, and keep nix-wasm (MMU, NOMMU) selectable.

**Architecture:**
- A second kernel service, `createUnkernelService`, with the same `LinuxKernelService` shape as today's nix-wasm `createKernelService`. A selector picks one of the two from the saved engine choice.
- The unkernel kernel runs **inline in one Yore module worker** (`createKernel({ worker: false })` inside the worker), so raw Ethernet, sound, `Fs` mounts and vsock are direct objects there.
- Page-side Yore services (vnet, `/Ctl`, `/Linux`, the guest tray, audio, Wayland windows, clipboard) reach the worker through one typed `MessagePort` protocol.
- Debian is upstream's published erofs image, mirrored unchanged to our R2 and read by HTTP range.
- Yore's guest agents live in the kw layer of a kernel bundle built from our `codebutler/unkernel` fork.

**Tech Stack:**
- TypeScript (pc, no build step, `bun test`)
- unkernel SDK and kernel 0.3.x (fork)
- wland (fork)
- Cloudflare production Worker (`infra/production`, PR #2591)
- GitHub Actions, on the lima `heavy` runner
- Zig or clang for static aarch64 agents
- agent-browser for verification

**Spec:** `docs/superpowers/specs/2026-12-01-unkernel-debian-linux-design.md` (read it first; this plan argues from it).

**Prior art to port, not copy blindly:**
- The `spike/unkernel-engine` branch (pc):
  - `sdk/platform/vendors/unkernel/{worker,console,display}.ts`
  - `apps/unkernel/*`
  - notes in `docs/superpowers/notes/2026-11-29-unkernel-spike.md`
- The nix-wasm `spike/wasm32-on-unkernel` branch: unkernel build steps in `spikes/wasm32-on-unkernel/FINDINGS.md`.

## Global Constraints

- **Workers:** no engine work on the page's main thread. The kernel, 9P/vsock serving, wland decoding and virgl all run in the engine worker (`.claude/rules/workers.md`).
- **No host puppeteering of the guest:** nothing types into a console to configure the guest (`.claude/rules/linux.md`). Guest behavior lives in the kw layer and reads boot configuration from `/proc/cmdline`.
- **No runtime third-party fetches.** Images come from the production site's own `/packages/linux-debian/…` route (`infra/production`; same-origin on yore.computer, CORS from previews and localhost), and guest traffic goes only through vnet.
- **Upstream:** never contact pithings or any upstream. Forks are `codebutler/unkernel` and `codebutler/wland`, and they are pinned by commit.
- **Platform layering:** `sdk/platform/vendors/unkernel/` is private. `sdk/lib/linux.ts` is the public face. Apps stay DOM-free (`bun run typecheck` gates).
- **Engine choice values:** `"debian" | "mmu" | "nommu"`, under storage key `yore.linux.mode`. Unknown or missing means `"debian"`. Clean break: no conversion of old values.
- **Ports:**
  - Yore `/Ctl`: vsock **1024**. unkernel's `va` must stay **off**.
  - `/Linux`: **1025**.
  - Guest tray: **1026**.
  - wland relay: **1023**.
  - kwtty: **1022**.
- **One CPU, `jit: true`.** Guest RAM is 2048 MiB on desktop; on small devices, `autoMemoryMiB()`-style fallbacks 1024/512.
- **Debug flag:** `localStorage["yore.linux.unkernelDebug"]="1"`. Log prefix `[linux-unkernel-<area>]`.
- **Gates before push:** `bun run lint && bun run format:check && bun run typecheck`, plus targeted `bun test <paths>`. Never the full suite locally (shared host).
- **Outward actions that need Eric's go-ahead at the time:** publishing to R2 (`publish=true`).

  Creating the two `codebutler/` forks is allowed.

## Review Focus

1. **The browser has no JSPI** (Safari < 27, older Firefox). Linux must show the plain unsupported message and offer nix-wasm, never hang on "starting". Test in Task 15.
2. **The network flips off/on while the guest runs, or vnet is disabled at boot.** The link state must follow `vnet.isEnabled()` as on nix-wasm, and with the virtual network off there is no device. Test in Task 8.
3. **A user's screen name isn't a valid Unix username** (spaces, uppercase, unicode, `root`, empty). Sanitize it deterministically, never fail boot. Test in Task 4.
4. **The page hides or reloads mid-write.** The changes disk must flush and a reload must find `apt`-installed packages intact. Test in Task 13 (sync on page hide) and Task 16 (acceptance).
5. **The image range host misbehaves:** it returns 200 instead of 206, the ETag changes mid-session, or it's offline after first use. Boot must fail with a clear message, not corrupt the changes disk. Test in Task 2 (Worker) and Task 7 (client error mapping).

---

### Task 1: Fork, build and vendor unkernel and wland

**Files:**
- Create: `vendor/unkernel/build.sh`, `vendor/unkernel/SOURCE.md`, `vendor/unkernel/dist/**`, `vendor/unkernel/wland/**`, `vendor/unkernel/README.md`
- Create: `vendor/unkernel/pin.test.ts`

**Interfaces:**
- Produces:
  - vendored `vendor/unkernel/dist/web.mjs` (createKernel, checkSupport, Fs, MemoryFs, openDataDisk, …);
  - `vendor/unkernel/dist/unkernel.wasm` (kernel bundle with the kw layer);
  - `vendor/unkernel/dist/virgl.{mjs,wasm}`;
  - `vendor/unkernel/wland/{engine.mjs,link-stream.mjs,wland.wasm}`;
  - `vendor/unkernel/SOURCE.md` with lines `UNKERNEL_REF=<sha>`, `WLAND_REF=<sha>`, `KERNEL_ABI=<n>`.

- [ ] **Step 1:** Fork `pithings/unkernel` → `codebutler/unkernel` and `pithings/wland` → `codebutler/wland` (`gh repo fork --org`, or under the `codebutler` user; do not open anything upstream). Pin the current `main` SHAs.
- [ ] **Step 2: Write the failing test** `vendor/unkernel/pin.test.ts`:
  - "SOURCE.md pins both forks": `UNKERNEL_REF` and `WLAND_REF` are 40-hex.
  - "build.sh uses the pinned refs": `build.sh` contains `${UNKERNEL_REF}` / `${WLAND_REF}` and no `pithings/` clone URL.
  - "kernel ABI is recorded": `KERNEL_ABI` is an integer.
- [ ] **Step 3:** Run `bun test vendor/unkernel/pin.test.ts`. Expected: FAIL (files missing).
- [ ] **Step 4:** Write `vendor/unkernel/build.sh`. It does three things: clone both forks at the pinned refs; build per their `.agents/toolchain.md` (clang ≥21, patched `wasm-ld` 22, Binaryen 133, Zig 0.16; use the steps the nix-wasm spike recorded in `spikes/wasm32-on-unkernel/FINDINGS.md`); copy `dist/` and the wland artifacts into `vendor/unkernel/`. Record each artifact's sha256 and the license list in `SOURCE.md`. Run it once.
- [ ] **Step 5:** Run `bun test vendor/unkernel/pin.test.ts`. Expected: PASS. Add the `vendor/unkernel` entry to `scripts/vendored-engine-imports.test.js` if that test enumerates engines, and run it.
- [ ] **Step 6: Commit** `chore(unkernel): vendor kernel, SDK and wland from codebutler forks`.

### Task 2: The production Worker serves Linux images with byte ranges

**Depends on:** PR #2591 (Cloudflare production hosting, `infra/production/`) being merged. Rebase onto it.

**Files:**
- Create: `infra/production/range.js`, `infra/production/range.test.js` (extract `worker.js`'s existing range handling into a tested helper)
- Modify: `infra/production/worker.js` (a `/packages/linux-debian/*` route), `infra/production/wrangler.toml` (bind `PACKAGES` to the `pc-packages` bucket)

**Interfaces:**
- Produces:
  - `parseRange(header: string | null, ifRange: string | null, etag: string, size: number): { offset: number; length: number } | "unsatisfiable" | null`, moved from `worker.js` unchanged in behavior. Single ranges only; `If-Range` must equal the ETag.
  - `GET|HEAD /packages/linux-debian/<version>/<file>` on the production Worker reads `env.PACKAGES` key `linux-debian/<version>/<file>`. A range returns **206** with `Content-Range`, `Accept-Ranges: bytes` and `ETag` (the object's `httpEtag`). The headers also include `Access-Control-Expose-Headers: Content-Range, Accept-Ranges, ETag, Content-Length`, so a cross-origin page (PR previews, localhost) can read them. `latest.json` gets `Cache-Control: no-store`; versioned files get `public, max-age=31536000, immutable`.
  - `debianImageBase(): string`, in `sdk/system/packages/internal/linux-debian-channel.ts` (Task 7). On the production origin it returns the same-origin `/packages/linux-debian/`. Elsewhere (previews, localhost) it returns the production origin's absolute URL from one constant, `PRODUCTION_ORIGIN` (the workers.dev staging host until DNS cutover, then `https://yore.computer`).

- [ ] **Step 1: Write the failing test** `range.test.js` (bun):
  - `parseRange("bytes=0-99", null, '"e"', 1000)` → `{offset:0,length:100}`
  - `("bytes=900-", …)` → `{offset:900,length:100}`
  - `("bytes=-100", …)` → `{offset:900,length:100}`
  - `("bytes=1000-1001", …)` → `"unsatisfiable"`
  - `("bytes=0-1,5-6", …)` → `null`
  - `("bytes=0-9", '"other"', '"e"', 1000)` → `null` (a stale If-Range serves the whole object)
  - `(null, …)` → `null`
- [ ] **Step 2:** Run `bun test infra/production/range.test.js`. Expected: FAIL.
- [ ] **Step 3:** Extract the helper and use it in the existing large-asset path, which must behave exactly as before. Add the `/packages/linux-debian/` route and the `PACKAGES` binding.
- [ ] **Step 4:** Run the test. Expected: PASS. Check by hand with `bunx wrangler dev` in `infra/production`: `curl -sI -H 'Range: bytes=0-15' http://127.0.0.1:8787/packages/linux-debian/<v>/debian.erofs` shows `206`, `content-range` and `access-control-expose-headers` (seed the object with `wrangler r2 object put --local`).
- [ ] **Step 5: Commit** `feat(production): serve Linux images with byte ranges`. It deploys with the site from `main` through `deploy-cloudflare.yml`; no separate Worker deploy.

### Task 3: Mirror upstream's Debian image to R2

**Files:**
- Create: `scripts/linux/mirror-unkernel-distro.ts`, `scripts/linux/mirror-unkernel-distro.test.ts`
- Create: `.github/workflows/linux-debian-mirror.yml`
- Modify: `.claude/rules/ci-workflows.md` (the audit list), `.claude/rules/disc-packages.md` (a short "linux-debian" section)

**Interfaces:**
- Consumes: `KERNEL_ABI` from `vendor/unkernel/SOURCE.md` (Task 1).
- Produces:
  - R2 keys `pc-packages/linux-debian/<version>/debian.erofs` and `pc-packages/linux-debian/<version>/packages.txt`;
  - the pointer `pc-packages/linux-debian/latest.json`: `{ "version": "<sha256[0:16]>", "abi": <int>, "image": { "url": "/packages/linux-debian/<version>/debian.erofs", "bytes": <int>, "sha256": "<hex>" }, "packages": "<url of packages.txt>" }`;
  - exported pure helpers:
    - `pickDistro(index: { abi: number | null; distros: { name: string; file: string; size: number; sha256: string }[] }, name: string, abi: number): { file: string; size: number; sha256: string }` (throws on a missing name or ABI mismatch);
    - `pointerFor(entry, base: string): LatestPointer`.

- [ ] **Step 1: Write the failing test**:
  - "picks debian at matching abi";
  - "throws on abi mismatch, naming both numbers";
  - "throws when debian is absent";
  - "pointer version is the first 16 hex of sha256";
  - "pointer url is under /packages/linux-debian/<version>/".
- [ ] **Step 2:** Run `bun test scripts/linux/mirror-unkernel-distro.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the helpers. The CLI:
  1. downloads `distros.json` and `debian.erofs` from `https://github.com/pithings/unkernel/releases/download/<tag>/` (a read-only GET, allowed by the spec);
  2. verifies the sha256;
  3. extracts the installed-package list (`dpkg-query` status inside the erofs via `fsck.erofs --extract`, or `/var/lib/dpkg/status` read with `erofs-utils`) into `packages.txt`;
  4. uploads with `rclone copyto --no-check-dest` (as the other disc workflows do);
  5. writes `latest.json` last.
- [ ] **Step 4:** Write the workflow:
  - `workflow_dispatch` with inputs `tag` (required) and `publish` (default `false`);
  - runs on `[self-hosted, linux, ARM64, lima, heavy]`;
  - `actions/setup-node@v4` (node 22) before `setup-bun`;
  - its own concurrency group, `linux-debian-mirror`, with `cancel-in-progress: false`;
  - without `publish`: verify only and print sizes.

  Add it to the audit list in `ci-workflows.md`.
- [ ] **Step 5:** Run the test. Expected: PASS.
- [ ] **Step 6: Commit** `feat(linux): workflow to mirror unkernel's published Debian image`. **Running it with `publish=true` needs Eric's go-ahead.**

### Task 4: Engine choice and guest identity

**Files:**
- Modify: `sdk/lib/linux/internal/mode.ts`, `sdk/lib/linux/internal/mode.test.ts`
- Create: `sdk/lib/linux/internal/guest-identity.ts`, `sdk/lib/linux/internal/guest-identity.test.ts`

**Interfaces:**
- Produces:
  - `export type LinuxEngineChoice = "debian" | "mmu" | "nommu"`
  - `export function normalizeLinuxMode(value: unknown): LinuxEngineChoice` (default `"debian"`)
  - `loadLinuxMode(storage?)`, `saveLinuxMode(mode, storage?)`, unchanged signatures but over `LinuxEngineChoice`
  - `export type NixWasmMode = "mmu" | "nommu"` (what `linux-store.ts` and `linux-channel.ts` keep using)
  - `export function unixUserName(screenName: string): string`
  - `export function unixHostName(computerName: string): string`

- [ ] **Step 1: Write the failing tests:**
  - **mode.test.ts:**
    - `normalizeLinuxMode(undefined)` → `"debian"`;
    - `"nommu"` → `"nommu"`;
    - `"mmu"` → `"mmu"`;
    - `"garbage"` → `"debian"`;
    - load with a throwing storage → `"debian"`.
  - **guest-identity.test.ts:**
    - `unixUserName("Eric Butler")` → `"eric-butler"`;
    - `"Ünïcode"` → `"unicode"`;
    - `"root"` → `"user"`;
    - `""` → `"user"`;
    - `"9lives"` → `"u9lives"`;
    - 40 chars → truncated to 32;
    - `unixHostName("Eric's Yore")` → `"erics-yore"`;
    - `""` → `"yore"`.
- [ ] **Step 2:** Run `bun test sdk/lib/linux/internal/mode.test.ts sdk/lib/linux/internal/guest-identity.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement:
  - `mode.ts`: widen the type and default.
  - `guest-identity.ts`, pure:
    - NFKD, then strip diacritics;
    - lowercase;
    - `[a-z0-9-]` with runs of anything else → `-`;
    - trim `-`;
    - a leading digit gets `u`;
    - the reserved names `root daemon bin sys nobody` → `user`;
    - max 32.

  Fix compile errors in `linux-store.ts`, `linux-channel.ts` and `sdk/lib/linux.ts` by typing their mode parameters as `NixWasmMode`.
- [ ] **Step 4:** Run the tests plus `bun test sdk/lib/linux sdk/system/packages/internal/linux-channel.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian engine choice and Unix-safe guest identity`.

### Task 5: The `LinuxKernelService` contract and engine selector

**Files:**
- Create: `sdk/lib/linux/internal/service.ts`, `sdk/lib/linux/internal/service.test.ts`
- Modify: `sdk/lib/linux.ts` (export the type, add `createLinuxService`)

**Interfaces:**
- Produces, in `service.ts`:

```ts
export interface LinuxKernelService {
  ensureBooted(): Promise<void>;
  openConsole(cols?: number, rows?: number): Promise<ShellSessionLike>;
  hasFreeConsole(): boolean;
  launchGuestApp(cmd: string): void;
  shutdown(opts?: { releaseLock?: boolean }): Promise<void>;
  reset(opts: { deleteHome: boolean }): Promise<void>;
  rollback?: () => Promise<void>; // absent = the engine can't
  flushCachedDiskOnPageHide(): void;
  isBooted(): boolean;
  isStarting(): boolean;
  onActivity(cb: (a: LinuxActivity) => void): () => void;
}
export interface ShellSessionLike { write(b: Uint8Array | string): void; onData(cb: (b: Uint8Array) => void): () => void; resize(cols: number, rows: number): void; kill(): void; }
```

  `sdk/lib/linux.ts` exports `createLinuxService(opts: KernelServiceOptions & { engine: () => LinuxEngineChoice }): LinuxKernelService`. It keeps one live inner service and builds the other lazily on engine change. `createKernelService` (nix-wasm) is adapted to the contract:
  - `reset` → `resetLinux({ keepHome: !deleteHome })`;
  - `rollback` → `rollbackLinux`;
  - `openConsole` passes no size.

- [ ] **Step 1: Write the failing test** `service.test.ts` with two fake inner services:
  - "routes to the chosen engine";
  - "switching engine shuts down the live one before booting the other";
  - "rollback is undefined when the inner service lacks it";
  - "reset passes deleteHome through".
- [ ] **Step 2:** Run `bun test sdk/lib/linux/internal/service.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the selector with an injectable `make: (choice) => LinuxKernelService` for the tests. Adapt `createKernelService` to the contract without changing its behavior.
- [ ] **Step 4:** Run the test plus `bun test sdk/lib/linux apps/linux`. Expected: PASS.
- [ ] **Step 5: Commit** `refactor(linux): one LinuxKernelService contract with an engine selector`.

### Task 6: The engine worker and its typed protocol

**Files:**
- Create: `sdk/platform/vendors/unkernel/protocol.ts`, `sdk/platform/vendors/unkernel/protocol.test.ts`
- Create: `sdk/platform/vendors/unkernel/engine-worker.ts` (module worker)
- Create: `sdk/platform/vendors/unkernel/client.ts` (page side)

**Interfaces:**
- Produces, in `protocol.ts`, closed discriminated unions:
  - **`ToWorker`:**
    - `{t:"boot"; imageUrl; imageBytes; imageSha256; dataDisk: {name; backend: "opfs"|"idb"}; cmdline; memoryMiB}`
    - `{t:"pty-open"; id; cols; rows; user}`
    - `{t:"pty-input"; id; bytes}`
    - `{t:"pty-resize"; id; cols; rows}`
    - `{t:"pty-kill"; id}`
    - `{t:"exec-detached"; cmd}`
    - `{t:"sync"}`
    - `{t:"shutdown"}`
  - **`FromWorker`:**
    - `{t:"progress"; stage; detail?}`
    - `{t:"booted"; ms}`
    - `{t:"error"; message}`
    - `{t:"pty-data"; id; bytes}`
    - `{t:"pty-exit"; id; code}`
    - `{t:"synced"}`
    - `{t:"exited"}`
  - **Ports:** extra `MessagePort`s are transferred in `boot` under named keys: `net`, `vsock`, `wayland`, `sound`, `files`, `gpu`. Each later task defines its own sub-protocol.
  - `buildCmdline(o: { user: string; host: string; reset?: "system" }): string` →
    `"console=hvc0 rdinit=/init kw.wayland=1 yore.user=<user> yore.host=<host>"`, plus `" yore.reset=system"` when set.
  - `client.ts`: `startEngine(opts): EngineClient`, where

```ts
EngineClient {
  post(m: ToWorker): void;
  on(cb: (m: FromWorker) => void): () => void;
  ports: Record<"net"|"vsock"|"wayland"|"sound"|"files"|"gpu", MessagePort>;
  terminate(): void;
}
```

  It spawns `new Worker(new URL("./engine-worker.ts", import.meta.url), { type: "module" })`.

- [ ] **Step 1: Write the failing test** `protocol.test.ts`:
  - `buildCmdline({user:"eric",host:"yore"})` equals the exact string above;
  - with `reset:"system"` it ends in `" yore.reset=system"`;
  - a `ToWorker` boot message survives `structuredClone`.
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/protocol.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `protocol.ts` and `client.ts`. In `engine-worker.ts`, on `boot`:
  1. `checkSupport()`; if not `jspi`, post `{t:"error", message:"JSPI unavailable"}`.
  2. `distro = { kind:"http", url: imageUrl, readOnly:true }` (`HttpDiskSpec`).
  3. Open the data disk with the fork's `backend` (`"opfs"` if `typeof FileSystemSyncAccessHandle !== "undefined"`, else `"idb"`), `template:"bundled"`, `name`.
  4. `createKernel({ worker:false, cpus:1, jit:true, memoryMiB, cmdline, distro, disks:[dataDisk], vsock:true, shm:true, gl:true, gpu:true, onProgress })`. Network, sound, mounts and Wayland are attached by later tasks through hooks on the `boot` path.
  5. Post `booted` after `vm.exec("sh",["-c","exit 0"])` succeeds.
  6. Map ptys via `vm.spawn(undefined, [], { pty:true, cols, rows, user })` → `pty-data` from `pty.output`, and `pty.ended` → `pty-exit`.
  7. `sync` → `vm.sync({timeout:5000})` then `synced`.
  8. `shutdown` → `vm.stop()` then `exited`.
  9. Debug-log each stage under `[linux-unkernel-boot]`.
- [ ] **Step 4:** Run the test. Expected: PASS. `bun run typecheck`. Expected: clean.
- [ ] **Step 5: Commit** `feat(linux): unkernel engine worker with a typed page protocol`.

### Task 7: The unkernel kernel service: boot, ptys, persistence, reset

**Files:**
- Create: `sdk/lib/linux/internal/unkernel-service.ts`, `sdk/lib/linux/internal/unkernel-service.test.ts`
- Create: `sdk/system/packages/internal/linux-debian-channel.ts`, `.test.ts`
- Modify: `sdk/system/packages/internal/registry.ts` (the `linux-debian` row)
- Modify: `apps/linux/manifest.ts` (`packages: ["linux", "linux-debian"]`)

**Interfaces:**
- Consumes: `EngineClient` (Task 6), `LinuxKernelService` (Task 5), `unixUserName`/`unixHostName` (Task 4), `acquireResourceLock` (`sdk/system/locks.ts:85`), `publicIdentity()` (`sdk/system/identity.ts`), `computerName` (`sdk/system/sharing.ts`).
- Produces:
  - `createUnkernelService(opts: { startEngine?: typeof startEngine; resolveImage?: () => Promise<DebianImage>; onBootProgress?: (p: LinuxBootProgress) => void; ctl?: CtlSeams }): LinuxKernelService`
  - `resolveDebianImage(): Promise<DebianImage>` with `DebianImage { version: string; abi: number; url: string; bytes: number; sha256: string }`. It throws `Error("Debian image needs engine ABI <x>, this build has <y>")` on mismatch with `KERNEL_ABI`.
  - The registry row:
    - `{ pkgId:"linux-debian", title:"Linux (Debian)", kind:"remote-image", channel:true, bytes, version }`;
    - Add/Remove shows its size; Remove clears the image cache and the changes disk.
    - Add a `kind` value `"remote-image"` to `PackageEntry` and teach `packages/internal/manage.ts` that it has no ISO to eject.
  - **The lock** is named `yore.linux.debian`.
  - **Image piece cache:** the worker's distro spec is `{ kind:"http", url, readOnly:true, persist:"linux-debian-<version>" }` (`HttpDiskSpec.persist`), so pieces read once survive sessions. Add/Remove's **Make available offline** action posts `{t:"prefetch-all"}` (add it to `ToWorker`), which reads the whole image through the same cache, with progress. Remove deletes that cache.
  - **The changes-disk store name** is `linux-debian-<imageVersion>`. A changed image version: tell the user (`notify`) and boot with `reset:"system"` into the new store, after copying `upper/home`. This copy is done in the guest by the kw-layer init (Task 11) when `yore.reset=system` is set. The host only keeps the old store's name for that one boot, as `yore.prev=<store>`.

  Simplest correct alternative, which the implementer may choose: keep the store name stable (`linux-debian`), and pass `yore.reset=system` once when the image version changes. The init then clears the system part and keeps `home`. **Prefer this; it needs no cross-store copy.**

- [ ] **Step 1: Write the failing tests:**
  - **unkernel-service.test.ts**, using a fake `startEngine` that records posts and scripts `FromWorker` replies:
    - "ensureBooted posts boot with the image url and the cmdline for the sanitized identity";
    - "a JSPI error rejects ensureBooted with a message containing 'browser'";
    - "openConsole returns a session whose write posts pty-input and whose onData receives pty-data";
    - "flushCachedDiskOnPageHide posts sync synchronously";
    - "reset({deleteHome:false}) shuts down then boots with yore.reset=system";
    - "reset({deleteHome:true}) deletes the changes-disk store";
    - "a changed image version boots once with yore.reset=system and notifies";
    - "a second ensureBooted while starting returns the same promise";
    - "lock busy → rejects with 'open in another tab'";
    - "the distro spec carries persist linux-debian-<version>";
    - "Make available offline posts prefetch-all".
  - **linux-debian-channel.test.ts:**
    - "resolves latest.json";
    - "ABI mismatch throws the exact message";
    - "a 404 pointer gives 'Not published yet'".
- [ ] **Step 2:** Run `bun test sdk/lib/linux/internal/unkernel-service.test.ts sdk/system/packages/internal/linux-debian-channel.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Boot progress maps worker `progress` stages onto `LinuxBootProgress` (`preparing` → `starting` → `ready`, `error`). Call `navigator.storage.persist()` through the existing seam if #2559 has landed; otherwise do it directly in `sdk/platform/` and leave a `TODO(#2559)` naming the ticket. Wire `create()` in `sdk/lib/linux.ts`'s `createLinuxService` so `"debian"` → `createUnkernelService`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian kernel service with persistence, reset and image channel`.

### Task 8: Network: a vnet port for the guest

**Files:**
- Create: `sdk/platform/vendors/unkernel/net-bridge.ts`, `sdk/platform/vendors/unkernel/net-bridge.test.ts`
- Modify: `engine-worker.ts` (attach on boot), `unkernel-service.ts` (`vnet.addPort`)

**Interfaces:**
- Produces:
  - `workerNetDevice(port: MessagePort, mac: Uint8Array): NetDevice`. Frames are `send(frame)` → `port.postMessage(frame, [frame.buffer])`; incoming → `kernel.receiveFrame(frame)` via `attach(kernel)`.
  - `pageNetStreams(port: MessagePort): { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; setLinkUp(up: boolean): void }`, matching `vnet.addPort(stream, { mac })` (`sdk/system/vnet.ts:1063`; readable is guest→bridge).
  - MAC `52:54:00:cb:00:03` (nix-wasm uses `…:02`).
  - Link state: the page sends `{link:boolean}`; the worker calls the SDK's link toggle if present, else drops frames while down.

- [ ] **Step 1: Write the failing test** with a real `MessageChannel`:
  - "a guest frame arrives on the page readable unchanged";
  - "a page write reaches receiveFrame";
  - "link down drops frames both ways";
  - "vnet disabled at boot → no device attached" (the service skips `net` when `!vnet.isEnabled()`, as nix-wasm does at `sdk/lib/linux.ts:681-702`, including the `vnet.enable({persist:false})` behavior there; mirror that exactly);
  - "detach on shutdown".
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/net-bridge.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. In `unkernel-service.ts`, add the port with `vnet.addPort(pageNetStreams(ports.net), { mac })`, follow `vnet` enable changes as `sdk/lib/linux.ts` does, and detach on shutdown.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian guest joins Yore's virtual network`.

### Task 9: Vsock services: `/Ctl`, `/Linux`, the guest tray

**Files:**
- Create: `sdk/platform/vendors/unkernel/vsock-bridge.ts`, `.test.ts`
- Modify: `engine-worker.ts`, `unkernel-service.ts`

**Interfaces:**
- Consumes: Yore's callback-style `VsockDevice { listen(port, cb: (conn) => void): void; unlisten?(port): void }` with `conn { onData(cb); onClose?(cb); write(b); close?() }`. These are expected by `serveCtlVsock` (`sdk/lib/emulator/internal/guest-ctl/vsock.ts`), `serveGuestFs` (`sdk/lib/linux/internal/guest-fs.ts`) and `serveGuestTray` (`sdk/lib/linux/internal/guest-tray.ts:76`).
- Produces:
  - Worker: `bridgeVsock(vm.vsock, port: MessagePort, ports: number[])`. It listens on each port and proxies every `VsockConnection` (`readable`/`writable`) as `{c:id, port}` / `{c:id, data}` / `{c:id, close}` messages.
  - Page: `pageVsockDevice(port: MessagePort): VsockDevice`.
  - Ports bridged: `[1024, 1025, 1026]`.

- [ ] **Step 1: Write the failing test**, a worker-side fake `Vsock` plus a real `MessageChannel`:
  - "a guest connection on 1025 reaches the page listener";
  - "bytes flow both ways in order";
  - "guest close fires onClose";
  - "page close ends the guest stream";
  - "an unlistened port gets no connection".
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/vsock-bridge.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. In `unkernel-service.ts`, after boot:
  - `serveCtlVsock(dev, opts.ctl)`;
  - `serveGuestFs(dev, { vfs })`;
  - `serveGuestTray(dev)`.

  These are the same calls as `sdk/lib/linux.ts:608-625`. Stop each one on shutdown.
- [ ] **Step 4:** Run the test plus `bun test sdk/lib/linux/internal/guest-fs.test.ts sdk/lib/linux/internal/guest-tray.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian guest's /Ctl, /Linux and tray over a vsock bridge`.

### Task 10: `/mnt/yore` over unkernel's `Fs`

**Files:**
- Create: `sdk/platform/vendors/unkernel/yore-fs.ts`, `.test.ts`
- Modify: `engine-worker.ts` (mount), `unkernel-service.ts` (page side)

**Interfaces:**
- Consumes:
  - `NinePVfs { stat, list, readBlob, write, mkdir, remove, move, openWrite? }` (`vendor/linux-wasm/runtime/ninep/server.ts:94`) from `ninePVfs(guestVfs)` (`sdk/system/files/internal/ninep-vfs.ts:67`). This applies the same writable rules nix-wasm uses.
  - unkernel `Fs` (`getattr`, `readdir`, `open` → `FsFile { read, write?, getattr?, close? }`, optional `create`, `mkdir`, `remove`, `rename`, `setattr`).
- Produces:
  - Page: `serveFsOverPort(vfs: NinePVfs, port: MessagePort): () => void`, request/response by id.
  - Worker: `portFs(port: MessagePort): Fs`, mounted with `vm.mount("/mnt/yore", portFs(ports.files))`.
  - Errors map to `FsError` codes `ENOENT`, `EROFS`, `EIO`, `EEXIST`, `ENOTDIR`, `EISDIR`.
  - Writes are buffered per open file and flushed on `close`/`fsync` through `openWrite` or `write`.

- [ ] **Step 1: Write the failing test**, a fake `NinePVfs` over an in-memory map plus a real `MessageChannel`:
  - "readdir lists names and types";
  - "read returns the byte range";
  - "write+close persists";
  - "a write to a read-only path returns EROFS";
  - "rename moves";
  - "a missing path returns ENOENT".
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/yore-fs.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): /mnt/yore in the Debian guest`.

### Task 11: Guest agents in the kw layer (fork)

**Files (in `codebutler/unkernel`, branch `yore-guest`, merged to fork `main`):**
- Create: `guest/base/rootfs/etc/init.d/yore-guest`, `guest/base/rootfs/etc/rc2.d/S90yore-guest` (symlink)
- Create: `guest/base/rootfs/usr/lib/kw/yore/{yorectl,ninepd,guest-status-notifier,x11-tray-bridge}` (static aarch64), plus `guest/yore/build.sh` that builds them from sources copied with provenance from nix-wasm (`userspace/yorectl.c`, `userspace/ninepd.c`, and `userspace/guest-status-notifier.c`, `userspace/x11-tray-bridge.c` from branch `feat/x11-tray-bridge-main`)
- Create: `guest/base/rootfs/usr/lib/kw/yore/identity`, `guest/base/rootfs/usr/lib/kw/yore/apt-refresh`
- Modify: `guest/base/initramfs/init`. Before the overlay mount, if `/proc/cmdline` has `yore.reset=system`, delete `/data/distros/<name>/upper/*` except `upper/home` and empty `work/`.

**Interfaces:**
- Consumes the cmdline keys `yore.user`, `yore.host`, `yore.reset` (Task 6 `buildCmdline`).
- Produces these guest behaviors:
  - **Identity:** creates user `$yore.user` (uid 1000, passwordless sudo, home `/home/$user`), replacing upstream's default `user` if present; sets the hostname to `$yore.host`.
  - **Agents:** starts `yorectl` (vsock 1024), `ninepd` (1025, dial-out CID 2, excluding `/mnt/yore`) and the tray agents (1026), each restarted if it exits.
  - **apt-refresh:** runs `apt-get update` in the background when `/var/lib/apt/lists` is older than 7 days and the network is up.
  - The kw-layer sources need no Yore runtime branch on the distro beyond Debian's sysv runlevel 2.

- [ ] **Step 1:** Port the four C sources. Build them static with `zig cc -target aarch64-linux-musl -static -O2` (or the fork's toolchain). Their vsock CIDs and ports must match the constants above. Keep `NINEPD_TCP_PORT`-style test seams.
- [ ] **Step 2:** Add the init script, the identity and apt-refresh scripts, and the initramfs reset branch. Rebuild the kernel bundle (`guest/build.sh base`, then the kernel bundle step).
- [ ] **Step 3: Verify in Node with the SDK** (`node`, Node ≥24). Boot the bundle with upstream's `debian.erofs` and `cmdline` `… yore.user=eric yore.host=yore`. `vm.exec("sh",["-c","id -un; hostname; pgrep -l yorectl; pgrep -l ninepd"])` → output contains `eric`, `yore`, `yorectl`, `ninepd`. Boot again with `yore.reset=system` after `touch /home/eric/keep /etc/drop`. Then `/home/eric/keep` exists and `/etc/drop` is gone.
- [ ] **Step 4:** Commit and push in the fork. Bump `UNKERNEL_REF` in pc's `vendor/unkernel/SOURCE.md`, rerun `vendor/unkernel/build.sh`, and run `bun test vendor/unkernel/pin.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit (pc)** `chore(unkernel): kernel bundle with Yore guest agents`.

### Task 12: Wayland, Xwayland, clipboard and cursors through wland

**Files:**
- Create: `sdk/platform/vendors/unkernel/wland-host.ts` (worker), `sdk/platform/vendors/unkernel/wayland-protocol.ts`, `sdk/platform/vendors/unkernel/wayland-protocol.test.ts`
- Create: `sdk/lib/linux/internal/unkernel-wayland.ts` (page), `sdk/lib/linux/internal/unkernel-wayland.test.ts`
- Modify: `sdk/platform/vendors/wayland/contract.ts` (if `mountToplevel` needs the spike's `app?` option; otherwise use `app:"linux"`)

**Interfaces:**
- Consumes:
  - the wland `createEngine({ link, rgba:true, decorations:"server", buffers:{open,close,read}, onEvent })` with the `pointer*`, `key*`, `requestResize`, `close`, `setSelection`/`readSelection`, `popupDismiss`, `setOutput`, `tick` methods (vendored `engine.mjs`);
  - `waylandWindowHost` (`sdk/lib/linux/internal/wayland-window-host.ts:230`: `mountToplevel`, `setCloseAction`, `setBodySize`, `close`; surface `blitPixels`, `setBacking`, `onKey`, `onPointer`);
  - Yore's clipboard seam (`sdk/system/clipboard.ts`).
- Produces:
  - **`WlToPage` messages:**
    - `{w:"open"; id; parent?; kind:"toplevel"|"popup"; x?; y?}`
    - `{w:"title"; id; title}`
    - `{w:"frame"; id; width; height; rects:{x;y;w;h;data:Uint8ClampedArray}[]}`
    - `{w:"cursor"; name? | image?}`
    - `{w:"configure"; id; width; height}`
    - `{w:"destroy"; id}`
    - `{w:"selection"; text}`
  - **`PageToWl` messages:**
    - `{w:"key"; id; code; down}`
    - `{w:"pointer"; id; x; y; buttons; kind:"move"|"down"|"up"|"wheel"; dx?; dy?}`
    - `{w:"resize"; id; width; height}`
    - `{w:"close"; id}`
    - `{w:"focus"; id}`
    - `{w:"selection"; text}`
    - `{w:"popup-dismiss"; id}`
  - The worker starts `wlandr` as the image does (`kw.wayland=1`; the relay is in upstream's Debian at `/usr/lib/kw/wlandr`). `vm.vsock.listen(1023)` feeds the engine, and the engine `tick`s every 16 ms only while a surface exists.
  - Page `attachUnkernelWayland(port, host = waylandWindowHost): () => void`:
    - toplevels → `mountToplevel({ app:"linux", instanceKey:"debian-"+id, title, clientDecorated:false })`;
    - popups → positioned child surfaces as the Greenfield path does for xdg popups;
    - frame rects → `blitPixels` on the damaged region;
    - pointer, keys, resize, close and focus routed back;
    - cursor names map to the toolkit cursor values the existing host supports;
    - selection ↔ the clipboard seam, guest → desktop only while a Linux window is active (same rule as nix-wasm).

- [ ] **Step 1: Write the failing tests:**
  - **wayland-protocol.test.ts:** messages structured-clone; a frame keeps its rect buffers transferable.
  - **unkernel-wayland.test.ts**, a fake host:
    - "open toplevel mounts one window with app linux";
    - "title retitles";
    - "frame blits only damaged rects";
    - "a close button posts close";
    - "destroy closes the window";
    - "a pointer down at (x,y) posts pointer down with window-local coords";
    - "resize settles post resize";
    - "a popup opens positioned under its parent and dismisses on outside press";
    - "selection from the guest sets the clipboard only while a Linux window is active".
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/wayland-protocol.test.ts sdk/lib/linux/internal/unkernel-wayland.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Port the spike's `display.ts` decoding into `wland-host.ts`, but send damage rects, not a reassembled full frame.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian Wayland and Xwayland windows via wland`.

### Task 13: Audio and GL scanout

**Files:**
- Create: `sdk/platform/vendors/unkernel/sound-bridge.ts`, `.test.ts`
- Modify: `sdk/lib/linux/internal/guest-audio.ts` (accept a `rate` in `params`; the worklet resamples from it instead of assuming 48 kHz), `sdk/lib/linux/internal/pcm-worklet.ts`, `pcm-worklet.test.ts`
- Create: `sdk/lib/linux/internal/unkernel-gpu.ts` (scanout window behind `localStorage["yore.linux.glScanout"]="1"`)

**Interfaces:**
- Consumes: the SDK `SoundSink { onChunk(chunk: { format: { rate; channels; format }; data; frames }) }`; Yore's sink `{ onPcm(streamId, bytes, params: { channels; rate }), onStop(streamId) }`.
- Produces:
  - Worker: `soundSinkOverPort(port): SoundSink`. It converts U8 to S16_LE and posts `{pcm: Uint8Array, channels, rate}` transferably.
  - Page: `servePcmOverPort(port, sink)`.
  - GPU: worker `vm.gl.gpu.onFrame` → `{gpu:"frame"; width; height; bitmap: ImageBitmap}` (transferred, no readback), presented on one "Linux GPU" toolkit window via the existing worker-canvas path. Flagged off by default.

- [ ] **Step 1: Write the failing tests:**
  - **sound-bridge.test.ts:**
    - "S16 passes through";
    - "U8 128 maps to S16 0";
    - "rate and channels reach onPcm";
    - "a stop after idle fires onStop".
  - **pcm-worklet.test.ts:** "44100 input is resampled to the context rate" (extends the existing tests).
- [ ] **Step 2:** Run `bun test sdk/platform/vendors/unkernel/sound-bridge.test.ts sdk/lib/linux/internal/pcm-worklet.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Pass `sound: soundSinkOverPort(ports.sound)` into `createKernel`; on the page, `servePcmOverPort(ports.sound, createGuestAudioSink().sink)`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian guest audio and a flagged GL scanout window`.

### Task 14: Applications menu and `launchGuestApp`

**Files:**
- Modify: `apps/linux/index.ts:205-262` (`APPLICATIONS_DIR`), `sdk/lib/linux/internal/unkernel-service.ts`

**Interfaces:**
- `APPLICATIONS_DIR` becomes engine-dependent through the service: add `applicationsDir(): string` to `LinuxKernelService`. For nix-wasm it is `"/Linux/run/current-system/sw/share/applications"`; for Debian, `"/Linux/usr/share/applications"`.
- `launchGuestApp(cmd)` on Debian posts `{t:"exec-detached", cmd}`. The worker runs `vm.spawn("sh", ["-c", cmd], { pty:false, user })`, detached, with `WAYLAND_DISPLAY`/`DISPLAY` from the image's environment. The host does not set them.

- [ ] **Step 1: Write the failing test** (extend `unkernel-service.test.ts`):
  - "applicationsDir is /Linux/usr/share/applications";
  - "launchGuestApp posts exec-detached with the exact cmd".
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement, and update `apps/linux/index.ts` to read `kernel.applicationsDir()`. Extend `apps/linux/no-typed-guest-env.test.ts`'s rule (no host-typed env) to cover the unkernel service's sources.
- [ ] **Step 4:** Run `bun test sdk/lib/linux apps/linux`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(linux): Debian applications in the tray menu`.

### Task 15: The Linux app: engine menu, Reset dialog, unsupported browsers, docs

**Files:**
- Modify: `apps/linux/index.ts`, `apps/linux/manifest.ts` (description), `apps/linux/help.md`, `docs/linux.md`
- Delete: the spike's `apps/unkernel/`, `sdk/lib/unkernel.ts`, `vendor/unkernel/prepare-store.mjs`, and the `shell/app-table.ts` entry, if they came over.

**Interfaces:**
- Consumes: `createLinuxService` (Task 5), `LinuxEngineChoice` (Task 4).
- Produces:
  - The tray submenu "Engine" with radio rows "Debian (aarch64)", "nix-wasm (MMU)", "nix-wasm (NOMMU)", keeping the existing switch confirm.
  - "Roll Back Linux…" only when `kernel.rollback` exists.
  - "Reset Linux…" opens a `customDialog` with a checkbox "Also delete my home folder" (default off), OK "Reset", and calls `kernel.reset({ deleteHome })`.
  - When boot fails with the JSPI error: an alert "This browser can't run the Debian engine (it needs WebAssembly JSPI: Chrome 137+, Firefox 153+, Safari 27+). Switch to nix-wasm?", with OK "Use nix-wasm", which saves `"nommu"` and boots.

- [ ] **Step 1: Write the failing test** `apps/linux/engine-menu.test.ts`, pure, over an extracted `engineMenuModel(selected, hasRollback)`:
  - three radio rows with the exact labels;
  - the checked row is the selected one;
  - no Roll Back row when `hasRollback` is false.
- [ ] **Step 2:** Run `bun test apps/linux/engine-menu.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement, update help and docs (engine choice, Debian, `apt`, Reset options), and delete the spike leftovers.
- [ ] **Step 4:** Run `bun test apps/linux sdk/lib/linux` and `bun run typecheck && bun run lint && bun run format:check`. Expected: PASS and clean.
- [ ] **Step 5: Commit** `feat(linux): engine menu, two-option Reset and unsupported-browser fallback`.

### Task 16: Acceptance in a real browser, e2e, PR

**Files:**
- Create: `scripts/e2e/linux-debian.mjs`
- Modify: `.github/workflows/linux-persistence-e2e.yml` (add a Debian job, only once the image is published)
- Create: `blog/2026-12-01-<slug>.md` (via the `session-blog-post` skill)

- [ ] **Step 1:** Prerequisites: #2591 merged and Task 2 deployed with the site; then, with Eric's go-ahead, run the mirror workflow with `publish=true` (Task 3). Check that `curl -sI -H 'Range: bytes=0-15' <image url>` gives `206`.
- [ ] **Step 2:** Write `scripts/e2e/linux-debian.mjs` covering acceptance items 1–3 and 6 from the spec:
  - boot, `id -un` = sanitized screen name, `hostname`;
  - `apt-get install -y cowsay && /usr/games/cowsay hi`;
  - reload, then cowsay is still there;
  - Reset with home kept: `~/keep` survives, the installed package is gone;
  - switch to NOMMU and back.

  Use `scripts/e2e/lib/linux-app.ts` `loadLinuxApp()` and the Terminal shell, never typed setup.
- [ ] **Step 3:** Run it locally against `bun run dev -- --port <free>` with `?user=E2E&saver=0&welcome=0&mocknet=1`, using one agent-browser session, closed after. Expected: all steps pass. Record cold and warm boot times.
- [ ] **Step 4:** Manual agent-browser checks with screenshots, against nix-wasm on `main` for each parity row (spec acceptance 2, 4, 5, 7):
  - LAN reach and the uplink consent prompt;
  - `foot` and `xeyes` windows (type, click, resize, close);
  - a GTK app from the tray Applications menu;
  - `aplay` sound through Yore's volume;
  - `/mnt/yore` and Filer `/Linux`;
  - clipboard both ways;
  - `/Ctl` open and notify;
  - a guest tray icon;
  - the JSPI message (simulate with a browser lacking JSPI, or `--js-flags=--no-experimental-wasm-jspi`).
- [ ] **Step 5:** Run all four gates (`bun run lint && bun run format:check && bun run typecheck`, plus targeted `bun test sdk/lib/linux apps/linux sdk/platform/vendors/unkernel sdk/system/packages vendor/unkernel infra/production scripts/linux`).
- [ ] **Step 6:** Write the blog post (`session-blog-post` skill). Open the PR with screenshots via `gh pr create --attach`. Link #2554, #2555, #2559, #2560, #2562. Commit `test(linux): Debian acceptance e2e` and push.
