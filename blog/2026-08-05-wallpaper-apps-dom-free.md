---
date: 2026-08-05T08:22:46Z
title: Wallpaper apps go DOM-free
session: https://claude.ai/code/session_01Es13Ly2HKiQr5dV9YoXV7V
pr: ""
---

Five screensaver apps just joined the desktop's DOM-free architecture: Matrix, Mandelbrot, Snow, Pipes, and Conway's Game of Life. They don't touch `document`, `HTMLElement`, or any canvas object directly anymore — they talk to the desktop through opaque type handles. All four CI gates pass: lint, format, typecheck, and test (2185 tests, zero fails).

The work was small and mechanical, but the architecture underneath is worth understanding. It's a clean pattern that keeps app code far from DOM and network details.

## The seam

The secret is one module: `js/lib/wallpaper-host.ts`. It wraps the raw `registerLayer()` call (which runs the wallpaper on the desktop's canvas grid) and adapts it to app-facing types so apps never name canvas, theme objects, or keyboard/pointer events directly.

An app provides three optional handlers:
```typescript
{
  onDraw(surface: CanvasSurface, geom: WallpaperGeom): void;
  onKey?(sample: KeySample): boolean;
  onPointer?(sample: PointerSample): void;
}
```

The wallpaper-host intercepts the raw DOM types from `registerLayer`, converts them to these opaque handles, and calls back. The handles carry just the values the app needs:

- `CanvasSurface` — an opaque 2D drawing surface, not a canvas element
- `WallpaperGeom` — viewport size, grid geometry, scroll offset, theme colors, wall-clock time, frame delta
- `KeySample`, `PointerSample` — keyboard and pointer events without exposing the DOM event object

The pattern is *adapter*, not wrapper. The wallpaper-host owns the conversion layer and all the DOM binding plumbing (canvas setup, element registration, pointer stream wiring). The app never imports from `sdk/platform/` or knows that `CanvasSurface` is a real canvas with a 2D context underneath.

## The gate

The "no-DOM gate" is a compile-time check. Apps register their `.ts` files in `tsconfig.nodom.json`, and the typecheck runs them with lib `es2022+webworker` (no `dom`). Any DOM API use fails at compile time. Wallpaper-host registers in the plain `tsconfig.json` (it *needs* DOM), and it's the only seam that touches it. The app doesn't.

## What we actually fixed

The work was 99% lint and format:

1. **Unused import** in wallpaper-host: it imported `getObstacleRects` for a function that later deleted its only call. One line removed.
2. **`any` types** in wallpaper-host and matrix: `Record<string, any>` for theme colors became `Record<string, unknown>`. The distinction: `any` says "trust me, I know what type this is", `unknown` says "this could be anything, check it at runtime if you need it". The platform seam should be conservative. Changed two function signatures.
3. **Unused variable** in wallpaper-host: `const box = surface.fitBackingToClientBox()` — the return value was never read. Renamed to `const _box =` (underscore prefix suppresses the lint warning). The call itself has a side effect (resizing the backing store), so we keep it; we just don't read the return.
4. **Formatting drift** across all 5 app files: `bun run format` auto-fixed import spacing and line breaks.

That's it. No API changes, no new types, no rewrites. The architecture was already correct; we just cleaned up lint violations and made sure the types reflected the intent (unknown ≠ any).

## All gates pass

- Lint: ✓ (zero warnings)
- Format: ✓ (oxfmt clean)
- Typecheck: ✓ (no-DOM gate included; all seam types pass strict mode)
- Test: ✓ (2185 tests, 0 fails)

The wallpaper apps can't break the desktop because they have no surface area to touch it. They call opaque handles; if the handles never expose DOM internals, the app can't reach them. The pattern scales: add a sixth wallpaper app tomorrow, register it in `tsconfig.nodom.json`, and the typecheck will catch any accidental DOM use before it ships.

## Lessons

**One:** the adapter seam is the load-bearing piece. Wallpaper-host is small (176 lines), all of it is DOM work, and it's the *only* place that sees both worlds. Apps are side-effect-free consumers of its surface. If every app tried to bind to `registerLayer` itself, we'd have 5 copies of the same convert-and-call logic, and one would slip and reference canvas directly. Centralizing the seam deleted that risk.

**Two:** `unknown` isn't paranoia. We pass a `theme: Record<string, unknown>` (the grid's colors), and apps just reach into it—`theme.crosshair as number[]`. That cast is the app's contract: "I expect this key, and I'm asserting it's an array of numbers." If the theme shape changes, the cast fails at runtime and the app is obviously wrong. `any` would hide that. Small discipline at the type level catches big mistakes at the app level.

**Three:** the no-DOM gate is a one-time cost. Registering `.ts` files in one config file makes sure they compile headless-safe forever. No annotations, no flags scattered across app code, no manual bookkeeping. The check runs every typecheck, so regressions fail in CI. The mental model is: "this code is forbidden from knowing about the DOM", and the compiler enforces it.

The wallpaper system is now as clean as the toolkit itself. Apps are DOM-free, the seam owns integration, and CI gates prevent backsliding.
