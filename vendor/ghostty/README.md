# Ghostty: source-only engine and browser bridge

**Never update this vendor through npm.** Do not add `ghostty-web` to any package
manifest, restore `build.json`, copy an npm bundle/WASM, or patch compiled dist
files. Bun is the source bundler here, not a source of Ghostty packages.

## Where the code comes from

| Component | Source of truth | Maintained source |
|---|---|---|
| Native terminal engine (`libghostty-vt`) | [ghostty-org/ghostty](https://github.com/ghostty-org/ghostty), `main` | [codebutler/ghostty](https://github.com/codebutler/ghostty), initially `yore-wasm` |
| Generic browser bridge and canvas renderer | Native C API integration based on `diegosouzapw/ghostty-web` | [codebutler/ghostty-web](https://github.com/codebutler/ghostty-web), `native-wasm` |
| Application packaging and desktop integration | This repository | `entry.mjs`, `build.sh`, and `sdk/platform/vendors/ghostty-terminal.ts` |

The executable pins are `GHOSTTY_UPSTREAM_REF`, `GHOSTTY_REF`, and
`GHOSTTY_WEB_REF` in [build.sh](./build.sh). [SOURCE.md](./SOURCE.md) is generated
from those pins. Branch names locate ongoing work; builds use exact commits.
The bridge's `ghostty` submodule must match `GHOSTTY_REF`.

The engine fork currently enables direct Kitty transfers on freestanding WASM,
rejects file/shared-memory transfers there, and uses Ghostty's native Wuffs PNG
decoder. The bridge handles the native ABI and canvas rendering. Keep those
fixes generic: no Yore-specific entry points, package recipes, or application
behavior in either fork. Host link navigation is an optional generic callback;
its application handler belongs in pc. The bridge also preserves wrapped history
rows, full grapheme clusters, and absolute buffer coordinates in its public
buffer/selection APIs. Selection invalidation wakes the coalesced render scheduler,
including idle drags and clearing; it does not wait for output or cursor blink.
Resize and font-change paints honor the configured scrollbar visibility too.
The fit addon guards synchronous recursion without dropping later size changes.
The terminal Find UI and search policy belong in pc.

Only publish to **codebutler-owned repositories**. Original upstream repositories
are read-only provenance: fetch and inspect them, but never post issues, PRs,
comments, or code there.

## Rebuild the current pins

Install Bun and the pinned engine's Zig toolchain (currently **Zig 0.16.0**), then
run from the pc repository root:

```sh
ZIG=/path/to/zig bash vendor/ghostty/build.sh
```

This fetches the pinned bridge and engine sources, compiles the WASM, bundles
the selected public exports, and regenerates `ghostty.mjs`, `ghostty-vt.wasm`,
`LICENSE`, and `SOURCE.md`. It does not install npm packages. Both runtime assets
are committed and loaded from the same origin for offline use.

For a clean local bridge checkout at the exact pinned commit:

```sh
GHOSTTY_WEB_SOURCE=/path/to/ghostty-web ZIG=/path/to/zig bash vendor/ghostty/build.sh
```

`vendor/build.sh` deliberately skips Ghostty because it has no `build.json`.
Edit source and build recipes, then rebuild; never hand-edit the four generated
files. Provenance text changes go in `build.sh`'s `SOURCE.md` template. This
README and `entry.mjs` are maintained inputs, not generated artifacts.

## Update to the latest native Ghostty

1. Read the current pins and check **the true engine upstream**, not npm or just
   ghostty-web:

   ```sh
   git ls-remote https://github.com/ghostty-org/ghostty.git HEAD refs/heads/main
   ```

   Record the exact upstream commit. A bridge update alone does not establish
   that the engine is current; "latest" means the checked main HEAD at update
   time, not an automatically advancing build dependency.
2. Fetch that revision into the `codebutler/ghostty` checkout and incorporate it
   on the maintained branch. Review the freestanding graphics changes against
   the new upstream; preserve still-needed fixes and remove any upstream has
   absorbed. Check upstream's Zig version requirement. Build and publish the
   engine commit to **codebutler/ghostty**.
3. Update the `ghostty` submodule in `codebutler/ghostty-web` to that published
   engine commit. Adapt its generic TypeScript bridge to native ABI changes
   (constructor, allocator, callbacks, render state, modes, image generations
   and placement layout). Update `scripts/build-wasm.sh` if Zig requirements
   changed. Keep PNG decoding native. Validate and publish the bridge commit to
   **codebutler/ghostty-web**.
4. Update all three pins in pc's `build.sh`. Keep its version/toolchain text,
   dependency license paths, and [docs/terminal.md §22.3](../../docs/terminal.md#223-the-renderer--source-built-libghostty-vt)
   consistent with the new sources. Build from the published pins using the
   command above. Commit all generated outputs together with the recipe changes.
5. Validate the actual artifacts: `bun test sdk/platform/vendors/ghostty.test.ts`,
   the browser fixture below, and a real Terminal app image demo with
   before/after screenshots. Run the repository gates (`bun run lint`,
   `bun run format:check`, `bun run typecheck`, `bun test`); also use the isolated
   `bun run test` runner when diagnosing shared-process interference. Do not
   dismiss failures without a baseline comparison.

After opening the development app with the repository-pinned agent-browser and
`?user=GhosttyTest&saver=0&welcome=0`, run in the same browser session:

```sh
bunx agent-browser eval "(async () => (await import('/scripts/e2e/ghostty-graphics.js')).verifyGhosttyGraphics())()"
```

The fixture checks real canvas pixels for image queries, transparency,
replacement/deletion, scrollback, native colors, PNG, layering, offsets, and
cropping. Also verify normal text, keyboard input, device replies, links, and
theme changes. Protocol acceptance alone does not prove an image was rendered.

Current supported scope and limits are in [SOURCE.md](./SOURCE.md) and
[docs/terminal.md](../../docs/terminal.md). Do not advertise animation, Sixel,
iTerm2 images, or file/shared-memory transfers without implementation and tests.
