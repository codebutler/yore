# AGENTS.md

The primary agent guide for this repo is `CLAUDE.md` (architecture, app model, dev loop, Playwright, CI gates). Read it first. This file only adds Cursor Cloud environment notes.

## Cursor Cloud specific instructions

- **Package manager is `bun`** (there is a `bun.lock`). `bun`/`bunx` are installed at `~/.bun/bin` and symlinked into `/usr/local/bin`, so they are on `PATH` in non-login shells too. Dependency install is `bun install` (this is the startup update script — you don't need to run it manually).
- **`xorriso` is required for the full test suite.** The `js/vfs/iso-builder.*` / `iso9660` / `iso-fs` tests shell out to the `xorriso` CLI; without it 10 tests fail with a spawn error. It is installed via `apt` in the VM snapshot — if a run ever shows those 10 (and only those) failures, `xorriso` is missing (`sudo apt-get install -y xorriso`).
- **No build step.** Use `bun run dev` for the Vite development-only native-ESM server and app HMR; it emits no build output. Use `python3 dev-server.py 8000` when testing the exact production service-worker transpilation path (never plain `python3 -m http.server`). See `CLAUDE.md` § "Dev loop".
- **CI gates** (run all four before pushing): `bun run lint`, `bun run format:check`, `bun run typecheck`, `bun test`. Details + auto-fixers in `CLAUDE.md` § "Dev loop".
- **App source is TypeScript served through a service worker.** `sw.js` transpiles `.ts`/`.tsx` on the fly, so runtime imports use the literal `.ts` extension (e.g. `import('/js/app-registry.ts')`, not `.js`). A page must be SW-controlled before importing `.ts`.
- **Driving the app headless with Playwright:** install once with `bunx playwright install chromium`; launch with `chromium.launch({ args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })` on this GPU-less VM. A Node/Playwright script must run from the repo root (`/workspace`) so it resolves the workspace `node_modules`. **Always** open with `?user=<name>&saver=0&welcome=0` (add `&mocknet=1` when you need YoreNet online) unless you are explicitly testing login, the screensaver, Tip of the Day, or the welcome sticky. More detail in `CLAUDE.md` § "Visual regression & Playwright".
