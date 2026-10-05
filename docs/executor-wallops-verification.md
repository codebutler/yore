# Wallops / Executor verification — 2026-10-05

The verified path is Wallops 2.2 → Executor MacTCP → the host network bridge →
Buzz's IRC proxy at `10.0.2.1:6667`. Both chat endpoints ran on the same desktop,
with disposable QA identities and dedicated rooms. No protocol traffic was
injected to simulate successful messages.

## Revisions and fixes

- Original PC base: `1116f1fa8`; the two Wallops commits were subsequently
  replayed onto current main `feda15b05` to exclude the old renderer branch.
- Executor: `25fd1b7a21229d4814a3427df725ec864c012ac4`, built with Emscripten 3.1.74.
- Fork [PR #8](https://github.com/codebutler/executor/pull/8): discoverable MacTCP
  resolver resource file for applications using `Get1IndResource`.
- Fork [PR #9](https://github.com/codebutler/executor/pull/9): retarget screen
  ports after framebuffer reallocation, retain offscreen bounds, and preserve
  SDL pixel depth.
- Fork [PR #10](https://github.com/codebutler/executor/pull/10): retain
  offscreen monochrome bitmaps and private mirror destinations when drawing
  classic scrollbars. All three PRs merged before PC re-vendoring.
- Restored original Wallops executable resources; only the Buzz default server
  and 32-bit-clean SIZE flag differ from the verified upstream resource fork.
  `wallops-package.test.ts` normalizes these two changes and checks its hash.
  See `vendor/executor/SOURCE.md` for reproducible packaging and provenance.
- Migrate only exact prior bundled resource-fork hashes; retain user deletions,
  replacement applications, and guest preferences.
- Dispose guest mirrors directly when their owner disappears; resize the menu
  bar in place. Window-close subscriptions are released on direct disposal.
- Forward worker stderr and expose display diagnostics through
  `localStorage["yore.executor.rootlessDebug"] = "1"`; MacTCP diagnostics use
  `yore.executor.netDebug`.

## Browser evidence

Used the repository-pinned `bunx agent-browser` (0.36.0), Chromium, and the
normal `python3 dev-server.py 8831` service-worker transpilation path. Final
verification used `http://localhost:8831/?user=WallopsShipQA&saver=0&welcome=0`,
with no `mocknet` flag. A temporary alternate engine server was used during
investigation, then final checks were repeated against the actual vendored
assets on the normal server.

| Check | Result |
|---|---|
| Fresh profile, default server and port | Connected, registered nickname, joined QA room, rendered topic and member list |
| Buzz → Wallops channel message | Rendered in both actual client transcripts |
| Wallops → Buzz channel message | Rendered in both actual client transcripts |
| Wallops → Buzz private message | Arrived in Buzz's IM window |
| Buzz → Wallops private reply | Rendered in Wallops's query tab |
| Desktop shrink/grow and continued input | Repeated size changes across repaired-engine sessions; continued sends, no worker exception |
| Menu bar and scrollbar rendering | No stray menu-bar arrows; control-port traces preserve destinations; zero dark artifact pixels in the affected region before and after resize |
| File menu | Opens and dismisses correctly; surrounding menu bar remains clean |
| `/reconnect` | QUIT and new registration/JOIN; same room and nickname restored |
| Guest `/quit` | IRC connection closed; zero remaining host mirrors for that instance |
| Relaunch with saved settings | Reconnected; one menu bar and one content mirror |
| Existing bundled installation upgrade | Resource fork migrated to the restored package hash |

Final channel proof messages were `Buzz to final vendored Wallops 2324` and
`Final vendored Wallops to Buzz 2324`. Final private proof messages were
`Final private message from Wallops 2325` and
`Final private reply from Buzz 2326`. They were typed through each client's UI.

### Browser-driver capability gaps

The pinned agent-browser keyboard path on this macOS host delivered incorrect
key codes to the guest; Shift+3 also caused repeated input. Canvas guest text
was therefore entered using a narrowly scoped Playwright **keyboard-only**
fallback attached to the existing QA browser. Agent-browser remained the
sole driver for navigation, mouse actions, inspection, and screenshots.

Agent-browser's console exposed worker ErrorEvent strings without the nested
wasm exception stack. A read-only CDP exception listener captured that stack
for diagnosis. Neither workaround is included in the shipped application.

### Screenshots

Artifacts captured and visually inspected (the initial chat proofs preceded the final scrollbar repair):

- `/private/tmp/wallops-shipping-channel.png`
- `/private/tmp/wallops-shipping-private.png`
- `/private/tmp/wallops-shipping-reconnect.png`
- `/private/tmp/wallops-menubar-before.png`
- `/private/tmp/wallops-menubar-after.png`
- `/private/tmp/wallops-menubar-resize.png`
- `/private/tmp/wallops-final-clean-menu-chat.png` (both private-message
  directions on the final vendored build, with the menu bar clean)
- `/private/tmp/wallops-integrated-final.png` (current-main integration, continued
  channel input after shrink/grow, clean menu bar)
- `/private/tmp/wallops-menu-open.png` (File menu open on the integrated revision)

The requested `gh image --repo codebutler/pc` attachment attempt failed because
no accessible GitHub browser session token was available. Regular GitHub CLI
repository authentication worked. Screenshots remain local; they were not
published through another destination.

## Automated checks

- `bun run lint`: pass.
- `bun run format:check`: pass.
- `bun run typecheck`: pass.
- Focused Executor, chat-proxy, inventory, and window-internals tests:
  173 pass, 0 fail (28 files, 627 assertions).
- Full `bun test` after integration with current main: 6,664 pass, 29 skip,
  30 fail across 6,723 tests in 764 files.

All ten non-timeout failing files pass when run separately (57 tests total):
`native-desktop-catalog-child.test.ts`, `open-dialog.test.ts`,
`open-write.test.ts`, `detach-settlement.test.ts`,
`transient-window-presentation.test.ts`, `desktop-window-binding.test.ts`,
`semantic-window-mounts.test.ts`, `desktop-runtime-skia-reversi.test.ts`,
`desktop-runtime-composition.test.ts`, and `desktop-runtime-skia.test.ts`.
The combined run shows cross-file state/mock contamination: already-bound
application/window runtimes, and the tic80 `toolkitApp` mock reaching real
Calculator composition and lacking `beginContentGeneration`.

The remaining failure, `native-desktop-brush-cpu.test.ts`, exceeded Bun's
five-second default timeout both in the combined run and its first isolated
run. A subsequent isolated run with `--timeout 30000` passed. No production
or test code was changed to suppress these failures. The stale Executor
inventory hash discovered during this work was corrected and its gate passes.

## Limits

This verifies the local Buzz IRC proxy and the exercised client lifecycle,
not every IRC feature or deployment. A separate remote Buzz peer, relay loss,
TLS/public IRC servers, file transfers, non-ASCII text, and exhaustive guest
menu/window interactions were not verified. The complete repository test run
is not green. These results do not support an unconditional “100% works” claim.
