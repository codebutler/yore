# UserControl design painting through generated Canvas events

Uses the generated `Canvas.onPaint` binding (from the thin-Wren-runtime work,
`blog/2026-11-05-generated-preview-without-desktop-access.md`). The preview still requires both
`#previewCanvas` naming an existing Canvas and a static `designPaint(painter,
data)` method. No form, control Load, or live timer is started.

## Source and boundary

- `sdk/wren/runtime/control-preview.ts`: opt-in parsing, literals, one worker
  per instance, generated subscription, updates, error overlay, and watchdog.
- `sdk/wren/generated/gui/pictures/host.ts`: `wrapCanvas` and the generated
  `Paint` adapter. The adapter supplies `Caller.drawing` to the toolkit and
  encodes the Painter through the generated event sample.
- `sdk/wren/types.ts`: `VMHosts.refuseMember` exposes the existing generic
  binding policy. `sdk/wren/stdlib.ts` composes it with `refuseUnfaked` and
  the desktop sandbox's member refusals; it cannot relax either.
- `sdk/wren/bindings/dispatch.ts`: `register` captures descriptor refusal,
  then checks member refusal on every call. JSON calls, binary calls, and
  positional posts use the same checked body. VM-local values and drawing
  do not pass through host-member dispatch.

The preview interns only its existing Canvas. During trusted bootstrap the
only allowed host member is `gui/pictures.Canvas.onPaint`. The bootstrap
subscribes a block with no user callback installed. After that interpret
settles, the allowance is revoked **before any module or control source is
interpreted**. Every host member is then refused, including another Paint
subscription and setters on a forged reference to the designer Canvas. Only
`TimeFormat` answers, from a copy of the preview's own (`test-time.ts`): it
begins with the hours the user chose, and a choice made there stays there.
This retains the former `hostAccess: "embedder-only"` restriction on user
code while permitting generated callback bookkeeping.

The subscription is a positional post. `index.ts` applies posts immediately;
the generated event registration and its native `onPaint` hook are synchronous.
The worker's messages reach `worker-client.ts` in order, with the post before
the interpret result. There is no asynchronous registration to await with an
extra host call. Tests exercise successful registration and a throwing
subscription hook, as well as a user module's attempted subscription after
revocation.

The callback calls `designPaint(e.painter, literalFactory.call())`. A factory
creates a fresh map for **every** paint, preserving the old per-interpret
literal behavior even when user drawing code modifies its data. Updates
replace the literal factory before requesting repaint. Updates during startup
are included before the first requested frame. Color changes still use
`CanvasPainting.previewColorScheme`.

An uncaught event block error is detected through `onBlockSettled`, not the
interpret return code (generated callback dispatch may return zero after a
block failed). Event encoding errors use `onEventError`. Failed subscription
or setter posts are also fatal to the preview. The overlay appears once,
reports the underlying error and user-source location, and ends the VM.
Stopping removes the overlay and ends the worker, including during startup or
runaway drawing. The 350 ms watchdog is unchanged.

## Evidence (2026-11-05)

The focused command is:

```sh
bun test sdk/wren/runtime/control-preview.test.ts sdk/wren/stdlib.test.ts
```

51 tests pass. New coverage includes worker drawing and property repaint,
fresh data on repeated paint, early property changes, disposal before and after
startup, watchdog, opt-in, error line/overlay, subscription-post failure, and
refusal of windows, controls, timers, files, HTTP, designer setters, and extra
Paint subscriptions. Generic revocation, positional posts, binary refusal,
local-value access and composition with existing policy run on both main and
worker backends. Tests were run failing first for revocation, attribution,
and fresh-map behavior.

All four final gates passed: `bun run lint`, `bun run format:check`,
`bun run typecheck`, `bun run test`. The four test shards reported 14,567 pass,
135 skip, zero fail. The full suite required loopback permission for the
relay-lifetime test's ephemeral local server.

Browser comparison used `python3 dev-server.py` and repository-pinned
`bunx agent-browser`, with separate sessions and
`?user=R19&saver=0&welcome=0`. Reference: `origin/main` at
`943dc22162604d859e998caebc2c7490a623e2c9`, extracted read-only into this
workspace. Wrench opened `/Apps/Accessories/Clock.wap` and saved its editable
copy. The design surface's hands, readout, calendar and chrome matched.

For explicit property/color/error checks, after desktop boot:

```sh
bunx agent-browser --session SESSION eval --stdin < docs/repros/wren-control-preview.js
bunx agent-browser --session SESSION eval 'window.r19Probe.previews[1].update({hour:4})'
bunx agent-browser --session SESSION screenshot /tmp/preview-light.png
bunx agent-browser --session SESSION eval 'window.r19Probe.previews[0].colorScheme("dark")'
bunx agent-browser --session SESSION screenshot /tmp/preview-dark.png
bunx agent-browser --session SESSION eval 'window.r19Probe.errors'
```

This mounts Clock's actual UserControl design image, invokes the production
preview API, and uses real drawing workers. The second clock's hour hand moves
from 10 to 4; the first responds to the dark palette; the third shows the error
overlay. Main reports `AnalogClock preview: R19 preview error`; R19 additionally
reports `(line 35)`, the control's source line. The screenshots are attached to
the PR. The matched light-mode fixture window (623 × 271 pixels at
120,80) had zero differing pixels across 168,833 pixels; the [session post](../blog/2026-11-05-generated-preview-without-desktop-access.md)
contains the final worker result.

The clock's right edge is clipped in both revisions, both in Wrench and in the
isolated fixture. This is existing design-surface geometry, not fixed or
claimed as full-render correctness by R19. No layout workaround was added.
