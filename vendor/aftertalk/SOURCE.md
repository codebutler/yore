# Vendored AfterTalk (WebAssembly embed) — provenance

AfterTalk is an AppleTalk stack, AFP server and AFP client in Swift. Its
`AfterTalkEmbed` product is a WASI preview-1 **reactor**: an embedder gives it
one Ethernet port and a storage backend, and it becomes a station on that LAN.
Yore runs it as an AppleShare file server on the virtual LAN
(`sdk/system/appletalk.ts`; rules in `.claude/rules/appletalk.md`).

**Do not hand-edit `aftertalk.wasm` — re-run `vendor/aftertalk/build.sh`.**
Engine fixes go to the source repository first; there is no `patches/`.

- Repository: https://github.com/codebutler/ClassicShare — **private** until it
  is renamed `codebutler/AfterTalk` and published, so the build is local-only
  for now (`AFTERTALK_REPO` in `build.sh` changes with the rename).
- Commit:  `63f3bad68aaab81cf147039f62d1806757f4b03d` — branch
  `feature/wasm-embed-set-info` (codebutler/ClassicShare PR #27, on top of
  PR #26's `feature/wasm-embed` at `1485e04`; neither merged when vendored).
  Two fixes found against a real System 7.5 client: Finder info set with
  FPSetFileParms/SetDirParms/SetFileDirParms reaches the host (the new
  `volumeSetInfo` volume call, 0x4D), and FPWrite gathers a whole
  multi-packet WriteContinue and releases it (writes had stalled 30 s per
  578 bytes).
- Built: 2026-11-12, swift.org Swift 6.4.2 + `swift-6.4.2-RELEASE_wasm` SDK,
  `wasm32-unknown-wasip1`, release, then binaryen `wasm-opt -Oz
  --strip-debug --strip-producers` (the repo's `Embed/build.sh`, whose
  two-station proof passed 24/24).

Artifact:
- `aftertalk.wasm` — 8,767,144 bytes (2.28 MB brotli),
  sha256 `a6f294a667e23c0ab0111ea7f955b4bc135d74f8b4d2e697149d6929cd0f865e`.

There is no JavaScript glue. `sdk/system/appletalk/internal/wasm.ts` loads the
module through the realm's wasm host (`sdk/platform/wasm.ts`) and implements
its imports: `aftertalk.host_send_frame`, `host_log`, `host_event`,
`host_volume_call`, and the WASI calls it makes (`clock_time_get`,
`random_get`, `environ_sizes_get`; the rest of the declared WASI surface
throws by name). `sdk/system/appletalk/internal/wasm.test.ts` pins the exact
import and export lists. The ABI reference is the repo's `Embed/README.md`.

**License:** the source repository carries no LICENSE file as of this commit,
so none is vendored here. Add the repository's license when it is published.

## Refreshing

```sh
# swift.org Swift 6.4.2 on PATH, its wasm SDK installed, wasm-opt and Node 22+
AFTERTALK_REF=<commit> bash vendor/aftertalk/build.sh
# or a local checkout:
AFTERTALK_SRC=/path/to/checkout bash vendor/aftertalk/build.sh
bun test sdk/system/appletalk
```

Then update the commit, size and sha256 above.
