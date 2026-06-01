# pc-ui v2 — Phase 0: Bootstrap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **This is plan 1 of 9** (one per spec phase). Source spec: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (Rollout → Phase 0). Canvas is explicitly out of scope (separate spec); **do not vendor CanvasKit in this phase.**

**Goal:** Stand up the v2 dev loop and sandbox: serve `.ts`/`.tsx` transpiled-in-browser by the service worker, run app code inside a SES Compartment with zero DOM access, render its returned Solid widget tree into a per-window Shadow DOM with per-window emotion CSS, and prove the whole pipeline with a hello-world app — plus the CI lint rules that make the DOM ban real.

**Architecture:** The repo ships `.ts`/`.tsx` source. `sw.js` gains a second responsibility: intercept `.ts`/`.tsx` GETs and transpile via vendored sucrase WASM (no on-disk build, caching off). `js/system/boot.js` calls SES `lockdown()` once, then `sandbox-host.js` spawns one `Compartment` per launched app with `endowments:{}` and a module map resolving `pc-ui` / `pc-os/*` to host-instantiated module records. The app's `App()` returns a Solid widget tree; the host renders it via Solid's **universal** renderer into a Shadow root, with a per-window emotion instance bound to that root as its `container`. Emotion + Solid run host-side; the compartment only ever holds plain widget-spec data and a `css(styleObject) → className` proxy.

**Tech Stack:** sucrase (WASM, type-strip + JSX), solid-js (universal renderer + reactivity), `@emotion/css` (`createInstance`), `ses` (Endo lockdown + Compartment), bun (test + vendor bundling), oxlint/custom-AST (DOM-ban lint). No app-level build step.

---

## ⚠️ Read first: spikes gate this phase

The spec flags three integration unknowns as **"the Phase 0 spike must confirm"** (spec §"Open questions / risks"). They are real — Solid uses module-level `Owner` stacks, emotion needs `document`, and SES `lockdown()` freezes intrinsics that both libraries touch. **Task 1 is a spike that resolves them and writes the decisions into the spec's deliverable section. Tasks 9–11 (renderer / emotion-instance / sandbox-host) depend on those decisions and must not be started until Task 1's decision gate is green.** Everything else (sucrase, SW, tsconfig, lint) is deterministic and can proceed in parallel with the spike.

If a spike outcome contradicts an assumption baked into a later task below, **stop and revise the plan** rather than forcing the code — that is the explicit contract of a spike.

---

## File structure

Created in this phase (all new):

| File | Responsibility |
|---|---|
| `vendor/sucrase/{entry.mjs,build.json,sucrase.mjs,SOURCE.md,LICENSE}` | sucrase `transform` re-export, bundled |
| `vendor/solid/{entry.mjs,build.json,solid.mjs,SOURCE.md,LICENSE}` | solid-js core + universal renderer + automatic jsx-runtime, bundled |
| `vendor/emotion/{entry.mjs,build.json,emotion.mjs,SOURCE.md,LICENSE}` | `@emotion/css` `createInstance` re-export, bundled |
| `vendor/ses/{entry.mjs,build.json,ses.mjs,SOURCE.md,LICENSE}` | Endo `ses` shim (`lockdown`, `Compartment`, `harden`), bundled |
| `vendor/package.json` | (modify) add the four deps above |
| `sw.js` | (modify) add `.ts`/`.tsx` transpile fetch handler |
| `tsconfig.json` | replaces `jsconfig.json` |
| `js/lib/pc-ui/jsx-runtime.ts` | re-exports Solid's automatic runtime (`jsx`, `jsxs`, `Fragment`) |
| `js/lib/pc-ui/primitives.ts` | Phase-0 minimal `Box`, `Text` (full set lands in Phase 1) |
| `js/lib/pc-ui/index.ts` | the `pc-ui` module specifier surface (re-exports primitives + Phase-0 stubs) |
| `js/lib/pc-ui-dom/emotion-css.ts` | `makeEmotionInstance(shadowRoot) → css` |
| `js/lib/pc-ui-dom/active-emotion.ts` | per-render `css` context holder (set by renderer mount, read by primitives) |
| `js/lib/pc-ui-dom/renderer.ts` | Solid universal renderer → real DOM, mounts into a Shadow root |
| `js/system/boot.ts` | entrypoint: SES lockdown, SW one-time-reload guard, launches hello-world |
| `js/system/sandbox-host.ts` | `loadApp(id) → Promise<{App}>`: spawn Compartment + module map + evaluate |
| `js/system/module-map.ts` | builds the `{ "pc-ui": record, ... }` map from host-instantiated modules |
| `js/apps/hello/manifest.ts` | `{ id:"hello", title:"Hello", icon:"window", kind:"app" }` |
| `js/apps/hello/index.tsx` | `export function App()` → one Window with one Label |
| `scripts/lint-dom-ban.mjs` | CI AST checker: DOM ban + app-import allowlist |
| `docs/superpowers/specs/...-v2-design.md` | (modify) fill the Phase-0 spike decisions into "Open questions" |
| `index.html` | (modify) load `js/system/boot.ts` as the single module entry |

> **Stubs that Phase 1 replaces:** the Phase-0 `Box`/`Text`/`Label`/`Window` are intentionally minimal — just enough to render visible text through the full pipeline. Phase 1 rewrites `primitives.ts` to the 10-primitive set and adds the real `Window`/`Label`. Keep the Phase-0 versions tiny and clearly comment `// Phase 0 stub — superseded in Phase 1`.

---

## Task 1: Spike — SES + Solid + emotion compatibility (decision gate)

**This is a research task, not TDD.** Its deliverable is a working throwaway proof + written decisions pinned into the spec. No production code from this task is kept except as reference.

**Files:**
- Create (throwaway): `spike/ses-solid-emotion/*` — delete after decisions are recorded.
- Modify: `docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md` (the three bullets under "Open questions / risks").

- [ ] **Step 1: Vendor the three libs into the spike scratch dir** (or `bun add` into a throwaway `spike/` package). Get `ses`, `solid-js`, `@emotion/css` importable in a bun + browser context.

- [ ] **Step 2: Resolve "does `lockdown()` break Solid/emotion?"** Write a script that calls `lockdown()` then imports Solid (`createSignal`, `createEffect`, universal `createRenderer`) and `@emotion/css` `createInstance`, and runs one reactive update + one `css({color:'red'})`. Run under bun AND in headless Chromium (the libs behave differently in each). Record: which `lockdown()` options are required (e.g. `{ errorTaming, overrideTaming: 'severe'|'moderate' }`) for both libs to function. **Decision gate A:** lockdown options pinned, both libs functional post-lockdown.

- [ ] **Step 3: Resolve "per-compartment Solid `Owner` bleed."** The spec's concern: Solid's reactive ownership is module-level. Confirm the chosen architecture — **Solid runs in the host realm only; compartments never import Solid.** Prove it: a compartment whose app builds a widget tree (plain data) hands it to the host; the host's single Solid instance owns all reactivity. Verify two apps' reactive state don't bleed (two `createSignal`s, independent updates). **Decision gate B:** confirm "Solid is host-realm-only; widget specs crossing the membrane are inert data; reactivity is created host-side when the renderer walks the spec." Write this into the spec.

- [ ] **Step 4: Resolve "emotion `css()` across the membrane."** Confirm the chosen architecture — **emotion runs host-side; the compartment's `pc-ui` `style:{}` objects are plain data; the host's per-window emotion instance turns them into class names during render.** Decide whether apps ever call `css()` directly (spec says widgets render `Box` with `style:{}` — so apps pass style objects, not class names; `css()` is invoked host-side). Prove a style object authored in a compartment becomes a hashed class inserted into a shadow root's emotion cache host-side. **Decision gate C:** confirm "no `css()` proxy crosses the membrane in the common path; style objects are data, resolved host-side at render."

- [ ] **Step 5: Resolve cross-realm binary-data policy.** Confirm `Blob`/`ArrayBuffer` returned from a host service to a compartment cross by reference (no copy), and that they expose no DOM traversal. Quick proof: host function returns a `Blob`; compartment reads `.size`/`.type`/`.arrayBuffer()`; confirm no `document`/`window` reachable from it. **Decision gate D:** membrane policy "structured types pass by reference; DOM-bearing objects never cross" pinned.

- [ ] **Step 6: Record decisions + delete the spike.** Edit the spec's three "Open questions" bullets (Endo module map for Solid+emotion; cross-realm binary data) to state the resolved decisions with the pinned `lockdown()` options. `rm -rf spike/`. Commit:

```bash
git add docs/superpowers/specs/2026-05-31-pc-ui-v2-design.md
git commit -m "docs(spec): pin Phase 0 SES/Solid/emotion spike decisions"
```

**Acceptance:** gates A–D all green and written into the spec. If gate B or C comes out differently (e.g. Solid *must* run per-compartment), revise Tasks 9–11 before proceeding.

---

## Task 2: Vendor sucrase

**Files:**
- Create: `vendor/sucrase/entry.mjs`, `vendor/sucrase/build.json`
- Modify: `vendor/package.json`
- Generated by build: `vendor/sucrase/sucrase.mjs`, `SOURCE.md`, `LICENSE`

- [ ] **Step 1: Add the dep.** In `vendor/package.json` `dependencies`, add `"sucrase": "3.35.0"` (pin to the latest 3.x at implementation time; record exact version).

- [ ] **Step 2: Write the re-export surface.** Create `vendor/sucrase/entry.mjs`:

```js
// Sucrase entry — re-exports the `transform` used by sw.js to transpile
// .ts/.tsx requests on the fly. Bundled into vendor/sucrase/sucrase.mjs.
export { transform } from "sucrase";
```

- [ ] **Step 3: Write the build manifest.** Create `vendor/sucrase/build.json`:

```json
{
  "packages": ["sucrase"],
  "expects": ["transform"],
  "tsNoCheck": true
}
```

- [ ] **Step 4: Build.**

Run: `vendor/build.sh sucrase`
Expected: `[vendor] sucrase done — <N> bytes`; `vendor/sucrase/sucrase.mjs` exists and is self-contained (the script's bare-import grep passes).

- [ ] **Step 5: Smoke-test the bundle under bun.**

```js
// vendor/sucrase/sucrase.smoke.test.ts
import { test, expect } from "bun:test";
import { transform } from "./sucrase.mjs";

test("strips TS types", () => {
  const out = transform("const x: number = 1; export {};", { transforms: ["typescript"] });
  expect(out.code).toContain("const x = 1");
  expect(out.code).not.toContain(": number");
});

test("compiles JSX with automatic runtime + import source", () => {
  const out = transform("const e = <div id='a'/>;", {
    transforms: ["typescript", "jsx"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    production: false,
  });
  expect(out.code).toContain("/js/lib/pc-ui/jsx-runtime");
  expect(out.code).toContain("jsx");
});
```

Run: `bunx tsc --noEmit` is N/A here; run `cd vendor/sucrase && bun test sucrase.smoke.test.ts`
Expected: 2 pass.

- [ ] **Step 6: Commit.**

```bash
git add vendor/package.json vendor/sucrase/
git commit -m "feat(phase-0): vendor sucrase for in-browser .ts/.tsx transpile"
```

---

## Task 3: Service worker `.ts`/`.tsx` transpile path

**Files:**
- Modify: `sw.js`
- Test: `sw.transpile.test.ts` (unit-tests the pure transpile helper, extracted so it imports headless)

- [ ] **Step 1: Extract the transpile logic into a testable pure helper.** Create `js/system/transpile.ts`:

```ts
import { transform } from "/vendor/sucrase/sucrase.mjs";

const TS_RE = /\.tsx?(\?|$)/;

export function isTranspileTarget(pathname: string): boolean {
  return TS_RE.test(pathname);
}

export function transpileSource(src: string, pathname: string): string {
  const out = transform(src, {
    transforms: pathname.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    production: false,
    filePath: pathname,
    sourceMapOptions: { compiledFilename: pathname },
  });
  return out.code;
}
```

- [ ] **Step 2: Write the failing test.** Create `js/system/transpile.test.ts`:

```ts
import { test, expect } from "bun:test";
import { isTranspileTarget, transpileSource } from "./transpile.ts";

test("recognizes .ts and .tsx, ignores .js", () => {
  expect(isTranspileTarget("/js/apps/hello/index.tsx")).toBe(true);
  expect(isTranspileTarget("/js/lib/pc-ui/index.ts")).toBe(true);
  expect(isTranspileTarget("/js/system/boot.ts?v=1")).toBe(true);
  expect(isTranspileTarget("/js/foo.js")).toBe(false);
});

test("transpiles tsx to js referencing the jsx-runtime", () => {
  const out = transpileSource("export const App = () => <Box/>;", "/js/apps/hello/index.tsx");
  expect(out).toContain("/js/lib/pc-ui/jsx-runtime");
  expect(out).not.toContain("=> <Box");
});
```

- [ ] **Step 3: Run it, expect failure.** Run: `bun test js/system/transpile.test.ts`. Expected: FAIL (`transpile.ts` not found / not yet created) — create the file from Step 1, then it should PASS. Run again, expect PASS.

- [ ] **Step 4: Wire the SW.** In `sw.js`, add the import at top and the fetch branch BEFORE the existing same-origin revalidate logic. The SW must be a module (`type: "module"` at registration — see Task 14):

```js
import { transform } from "/vendor/sucrase/sucrase.mjs";

// ... existing install/activate ...

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith(".ts") || url.pathname.endsWith(".tsx")) {
    event.respondWith(transpileAndServe(req, url.pathname));
    return;
  }
  // existing behavior for everything else:
  event.respondWith(fetch(req, { cache: "no-cache" }));
});

async function transpileAndServe(req, pathname) {
  // Caching disabled in Phase 0 — transpile every request fresh.
  const res = await fetch(req, { cache: "no-cache" });
  if (!res.ok) return res;
  const src = await res.text();
  const code = transform(src, {
    transforms: pathname.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"],
    jsxRuntime: "automatic",
    jsxImportSource: "/js/lib/pc-ui",
    production: false,
  }).code;
  return new Response(code, { headers: { "Content-Type": "text/javascript", "Cache-Control": "no-store" } });
}
```

> Note: `sw.js` itself stays `.js` (the SW can't transpile the file that bootstraps the transpiler). Keep the duplicated `transform(...)` options in sync with `transpile.ts` — they are the same shape; the helper exists for headless unit-testing, the SW inlines it because a SW module importing `transpile.ts` would itself be `.ts`.

- [ ] **Step 5: Commit.**

```bash
git add sw.js js/system/transpile.ts js/system/transpile.test.ts
git commit -m "feat(phase-0): SW transpiles .ts/.tsx via sucrase"
```

---

## Task 4: `tsconfig.json` replaces `jsconfig.json`

**Files:**
- Create: `tsconfig.json`
- Delete: `jsconfig.json`

- [ ] **Step 1: Write `tsconfig.json`.** Carry forward jsconfig's options, drop `allowJs`/`checkJs` (we're TS now), add JSX config pointing at the Solid runtime:

```json
{
  "compilerOptions": {
    "noEmit": true,
    "target": "esnext",
    "module": "esnext",
    "moduleResolution": "bundler",
    "lib": ["esnext", "dom", "dom.iterable"],
    "strict": true,
    "jsx": "preserve",
    "jsxImportSource": "/js/lib/pc-ui",
    "allowImportingTsExtensions": true,
    "verbatimModuleSyntax": false,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "types": []
  },
  "include": ["js/**/*.ts", "js/**/*.tsx", "js/types/**/*.d.ts"],
  "exclude": ["vendor/**", "img/**", "node_modules/**"]
}
```

> `jsx: "preserve"` keeps JSX in tsc's view (sucrase does the actual transform at serve time); `jsxImportSource` makes tsc resolve `<Box/>` against `/js/lib/pc-ui/jsx-runtime`. `strict: true` is the v2 goal ("JSDoc types → real TS types"); if it produces overwhelming noise on day one, relax to `strict: false` and file a follow-up — but prefer strict.

- [ ] **Step 2: Delete jsconfig.** `git rm jsconfig.json`.

- [ ] **Step 3: Verify tsc runs (no source yet → trivially clean).** Run: `bunx tsc --noEmit`. Expected: exit 0 (no `.ts`/`.tsx` files yet, or only those created in prior tasks — fix any errors before committing).

- [ ] **Step 4: Commit.**

```bash
git add tsconfig.json
git rm jsconfig.json
git commit -m "feat(phase-0): tsconfig.json replaces jsconfig.json"
```

---

## Task 5: Vendor solid-js (core + universal renderer + jsx-runtime)

**Files:**
- Create: `vendor/solid/entry.mjs`, `vendor/solid/build.json`
- Modify: `vendor/package.json`

- [ ] **Step 1: Add the dep.** Add `"solid-js": "1.9.3"` (pin latest 1.9.x at implementation time) to `vendor/package.json`.

- [ ] **Step 2: Re-export surface.** Create `vendor/solid/entry.mjs` exposing the three faces pc-ui needs — reactivity core, the universal renderer factory, and the automatic JSX runtime:

```js
// Solid surface for pc-ui-dom. Core reactivity + control flow, the
// UNIVERSAL renderer factory (so the same widget code can target a
// canvas backend later), and the automatic jsx-runtime entrypoints.
export {
  createSignal, createEffect, createMemo, createRoot, onCleanup, onMount,
  createContext, useContext, untrack, batch,
} from "solid-js";
export { For, Show, Index, Switch, Match, ErrorBoundary } from "solid-js";
export { createRenderer } from "solid-js/universal";
export { jsx, jsxs, Fragment } from "solid-js/h/jsx-runtime";
```

- [ ] **Step 3: build.json.**

```json
{
  "packages": ["solid-js"],
  "expects": ["createSignal", "createEffect", "createRenderer", "For", "jsx", "jsxs", "Fragment"],
  "tsNoCheck": true
}
```

- [ ] **Step 4: Build + verify exports.** Run: `vendor/build.sh solid`. Expected: done line; export verifier passes for all 7 `expects`. If `solid-js/h/jsx-runtime` isn't a resolvable subpath in the installed version, find the correct automatic-runtime entry (`solid-js/jsx-runtime` or via `solid-js/web`) and update entry.mjs — **the Step-2 import path is the most version-fragile line in this task; confirm against `node_modules/solid-js/package.json` `exports`.**

- [ ] **Step 5: Commit.**

```bash
git add vendor/package.json vendor/solid/
git commit -m "feat(phase-0): vendor solid-js (reactivity + universal renderer + jsx-runtime)"
```

---

## Task 6: Vendor `@emotion/css`

**Files:**
- Create: `vendor/emotion/entry.mjs`, `vendor/emotion/build.json`
- Modify: `vendor/package.json`

- [ ] **Step 1: Add the dep.** Add `"@emotion/css": "11.13.5"` (pin latest 11.x) to `vendor/package.json`.

- [ ] **Step 2: Re-export surface.** Create `vendor/emotion/entry.mjs`:

```js
// Per-window emotion instances. createInstance({ container: shadowRoot })
// builds a cache+sheet bound to that shadow root so hashed classes land
// INSIDE the shadow, not document.head.
export { createInstance } from "@emotion/css/create-instance";
```

- [ ] **Step 3: build.json.**

```json
{
  "packages": ["@emotion/css"],
  "expects": ["createInstance"],
  "tsNoCheck": true
}
```

- [ ] **Step 4: Build.** Run: `vendor/build.sh emotion`. Expected: done line; `createInstance` verified. Confirm the `@emotion/css/create-instance` subpath against the installed package's `exports` map; fall back to `@emotion/css` default `createInstance` export if needed.

- [ ] **Step 5: Commit.**

```bash
git add vendor/package.json vendor/emotion/
git commit -m "feat(phase-0): vendor @emotion/css (per-window createInstance)"
```

---

## Task 7: Vendor `ses` (Endo lockdown + Compartment)

**Files:**
- Create: `vendor/ses/entry.mjs`, `vendor/ses/build.json`
- Modify: `vendor/package.json`

- [ ] **Step 1: Add the dep.** Add `"ses": "1.10.0"` (pin latest 1.x) to `vendor/package.json`.

- [ ] **Step 2: Re-export surface.** `ses` installs globals as a side-effect on import (`lockdown`, `Compartment`, `harden`). Create `vendor/ses/entry.mjs` that imports for side-effect and re-exports the globals as named exports so callers don't depend on global pollution timing:

```js
// Endo SES shim. Importing 'ses' installs lockdown/Compartment/harden
// as globals. We re-export them as named bindings for explicit use.
import "ses";
export const lockdown = globalThis.lockdown;
export const Compartment = globalThis.Compartment;
export const harden = globalThis.harden;
```

- [ ] **Step 3: build.json.**

```json
{
  "packages": ["ses"],
  "expects": ["lockdown", "Compartment", "harden"],
  "tsNoCheck": true
}
```

- [ ] **Step 4: Build.** Run: `vendor/build.sh ses`. Expected: done line; symbols verified. (If the export verifier trips on the `globalThis.X` indirection, the symbols still appear textually in the bundle — confirm by grep.)

- [ ] **Step 5: Commit.**

```bash
git add vendor/package.json vendor/ses/
git commit -m "feat(phase-0): vendor ses (Endo lockdown + Compartment)"
```

---

## Task 8: `jsx-runtime.ts` — Solid automatic runtime endpoint

**Files:**
- Create: `js/lib/pc-ui/jsx-runtime.ts`
- Test: `js/lib/pc-ui/jsx-runtime.test.ts`

> Depends on Task 5 (solid vendored). This replaces the discarded branch's *stub* that threw "not wired up yet".

- [ ] **Step 1: Write the failing test.**

```ts
import { test, expect } from "bun:test";
import { jsx, Fragment } from "./jsx-runtime.ts";

test("jsx delegates to the component function with props", () => {
  const Comp = (props: { id: string }) => ({ tag: "comp", props });
  const el = jsx(Comp, { id: "x" }) as any;
  expect(el.props.id).toBe("x");
});

test("Fragment is exported", () => {
  expect(Fragment).toBeDefined();
});
```

- [ ] **Step 2: Run, expect fail.** Run: `bun test js/lib/pc-ui/jsx-runtime.test.ts`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement.** Create `js/lib/pc-ui/jsx-runtime.ts`:

```ts
// JSX automatic-runtime endpoint resolved by sucrase's jsxImportSource.
// Re-exports Solid's runtime. The future canvas backend swaps its own
// jsx-runtime via the SES module map.
export { jsx, jsxs, Fragment } from "/vendor/solid/solid.mjs";
```

- [ ] **Step 4: Run, expect pass.** Run: `bun test js/lib/pc-ui/jsx-runtime.test.ts`. Expected: PASS. (Bun resolves the `/vendor/...` absolute import via the project root; if it does not, add a bun loader/tsconfig path alias mapping `/vendor/*` → `vendor/*` and `/js/*` → `js/*`, and document it — Playwright/browser already resolves absolute paths against the server root.)

- [ ] **Step 5: Commit.**

```bash
git add js/lib/pc-ui/jsx-runtime.ts js/lib/pc-ui/jsx-runtime.test.ts
git commit -m "feat(phase-0): jsx-runtime re-exports Solid automatic runtime"
```

---

## Task 9: Per-window emotion instance

**Files:**
- Create: `js/lib/pc-ui-dom/emotion-css.ts`, `js/lib/pc-ui-dom/active-emotion.ts`
- Test: `js/lib/pc-ui-dom/emotion-css.test.ts`

> Depends on Task 1 gate C (style objects resolve host-side) + Task 6 (emotion vendored).

- [ ] **Step 1: Write `active-emotion.ts`** — the per-render context holder the renderer sets and primitives read (so a `Box`'s `style:{}` resolves against the right window's cache):

```ts
import type { Interpolation } from "/vendor/emotion/emotion.mjs";

let active: ((style: object) => string) | null = null;

export function withActiveCss<T>(css: (style: object) => string, fn: () => T): T {
  const prev = active;
  active = css;
  try { return fn(); } finally { active = prev; }
}

export function activeCss(style: object): string {
  if (!active) throw new Error("activeCss called outside a window render scope");
  return active(style);
}
```

- [ ] **Step 2: Write the failing test for `makeEmotionInstance`.**

```ts
import { test, expect } from "bun:test";
import { makeEmotionInstance } from "./emotion-css.ts";

test("returns a css() bound to a container that yields a class name", () => {
  // jsdom or happy-dom shadow root shim; minimal: an object with the
  // shape emotion's createInstance container needs. Use the real DOM in
  // a Playwright test if jsdom can't host createInstance.
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const css = makeEmotionInstance(root);
  const cls = css({ color: "red" });
  expect(typeof cls).toBe("string");
  expect(cls.length).toBeGreaterThan(0);
});
```

> If `@emotion/css` `createInstance` can't run under bun's DOM shim, move this assertion to a Playwright check (the spec already allows DOM-dependent verification in a real browser). Keep the bun test for the pure parts; gate the DOM part behind a Playwright spec in Task 13.

- [ ] **Step 3: Run, expect fail.** Run: `bun test js/lib/pc-ui-dom/emotion-css.test.ts`. Expected: FAIL (module missing).

- [ ] **Step 4: Implement.**

```ts
import { createInstance } from "/vendor/emotion/emotion.mjs";

// One emotion cache+sheet per app window, bound to the window's shadow
// root so hashed classes insert INTO the shadow (not document.head,
// where they couldn't cross the boundary).
export function makeEmotionInstance(shadowRoot: ShadowRoot): (style: object) => string {
  const instance = createInstance({ key: "pcui", container: shadowRoot as unknown as HTMLElement });
  return instance.css as (style: object) => string;
}
```

- [ ] **Step 5: Run, expect pass** (or green Playwright equivalent). Run: `bun test js/lib/pc-ui-dom/emotion-css.test.ts`.

- [ ] **Step 6: Commit.**

```bash
git add js/lib/pc-ui-dom/emotion-css.ts js/lib/pc-ui-dom/active-emotion.ts js/lib/pc-ui-dom/emotion-css.test.ts
git commit -m "feat(phase-0): per-window emotion instance bound to shadow root"
```

---

## Task 10: Solid universal DOM renderer + Phase-0 primitives

**Files:**
- Create: `js/lib/pc-ui-dom/renderer.ts`
- Create: `js/lib/pc-ui/primitives.ts`, `js/lib/pc-ui/index.ts`
- Test: covered by the hello-world Playwright spec in Task 13 (renderer output is DOM — verify in browser, not bun)

> Depends on Task 1 gates B+C, Task 5, Task 9.

- [ ] **Step 1: Implement the universal renderer.** `js/lib/pc-ui-dom/renderer.ts` configures Solid's `createRenderer` against real DOM node ops, and exports a `mountWidget(tree, shadowRoot, css)` that establishes the active-emotion scope and renders:

```ts
import { createRenderer } from "/vendor/solid/solid.mjs";
import { withActiveCss } from "./active-emotion.ts";

const r = createRenderer<Node>({
  createElement: (tag) => document.createElement(tag),
  createTextNode: (t) => document.createTextNode(t),
  replaceText: (node, t) => { (node as Text).data = t; },
  setProperty: (node, name, value) => {
    if (name === "class") (node as Element).setAttribute("class", value as string);
    else if (name.startsWith("on") && typeof value === "function") {
      (node as Element).addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    } else if (value == null) (node as Element).removeAttribute(name);
    else (node as Element).setAttribute(name, String(value));
  },
  insertNode: (parent, node, anchor) => parent.insertBefore(node, anchor ?? null),
  removeNode: (parent, node) => parent.removeChild(node),
  isTextNode: (node) => node.nodeType === 3,
  getParentNode: (node) => node.parentNode ?? undefined,
  getFirstChild: (node) => node.firstChild ?? undefined,
  getNextSibling: (node) => node.nextSibling ?? undefined,
});

export const { effect, memo, createComponent, insert, spread, mergeProps } = r;

// Mount an app's widget tree into a shadow root with its emotion scope.
export function mountWidget(tree: () => Node, shadowRoot: ShadowRoot, css: (s: object) => string): () => void {
  return r.render(() => withActiveCss(css, tree), shadowRoot as unknown as HTMLElement);
}
```

> The exact `createRenderer` option names follow Solid's universal-renderer contract — confirm against the installed `solid-js/universal` types during implementation and adjust. This is host-realm code (lint allows DOM here).

- [ ] **Step 2: Implement Phase-0 minimal primitives.** `js/lib/pc-ui/primitives.ts` — just enough to render text with a style. These are **inert widget-spec builders**: they return objects the renderer interprets; they touch no DOM (they run in the compartment).

```ts
// Phase 0 stub primitives — superseded by the full 10-primitive set in Phase 1.
import { activeCss } from "/js/lib/pc-ui-dom/active-emotion.ts";

type Child = unknown;
export function Box(props: { style?: object; onClick?: () => void } = {}, ...children: Child[]) {
  return { _pcui: "element", tag: "div", className: props.style ? activeCss(props.style) : undefined, props, children };
}
export function Text(props: { style?: object } = {}, ...children: Child[]) {
  return { _pcui: "element", tag: "span", className: props.style ? activeCss(props.style) : undefined, props, children };
}
```

> **Spike dependency:** Step 1 gate C decided that `style:{}` resolves host-side. If the chosen design resolves styles during the renderer's walk (not inside the primitive call), move the `activeCss(...)` call out of the primitive and into the renderer's `setProperty`/insert path, and have primitives carry the raw `style` object instead of a `className`. Implement whichever the spike pinned.

- [ ] **Step 3: Write the `pc-ui` surface.** `js/lib/pc-ui/index.ts`:

```ts
// The `pc-ui` module specifier (resolved by the SES module map).
// Phase 0: primitives + minimal Window/Label stubs. Phase 1 expands.
export { Box, Text } from "./primitives.ts";
export { For, Show, createSignal, createEffect } from "/vendor/solid/solid.mjs";
export { Window, Label } from "./phase0-stubs.ts";
```

- [ ] **Step 4: Phase-0 Window/Label stubs.** `js/lib/pc-ui/phase0-stubs.ts`:

```ts
// Phase 0 stubs — replaced by real widgets in Phase 1. Just enough chrome
// to prove a Window renders a titled box containing a Label.
import { Box, Text } from "./primitives.ts";
export function Label(props: { style?: object } = {}, ...children: unknown[]) {
  return Text({ style: { font: "var(--cb-titlebar-font, inherit)", ...(props.style ?? {}) } }, ...children);
}
export function Window(props: { title: string; width?: number; height?: number } = { title: "" }, ...children: unknown[]) {
  return Box({ style: { border: "1px solid rgb(var(--c-fg) / 0.3)", width: `${props.width ?? 320}px`, minHeight: `${props.height ?? 200}px` } },
    Box({ style: { padding: "2px 6px", background: "rgb(var(--c-accent) / 0.2)" } }, Text({}, props.title)),
    Box({ style: { padding: "8px" } }, ...children),
  );
}
```

- [ ] **Step 5: tsc clean.** Run: `bunx tsc --noEmit`. Expected: exit 0. Fix type errors.

- [ ] **Step 6: Commit.**

```bash
git add js/lib/pc-ui-dom/renderer.ts js/lib/pc-ui/primitives.ts js/lib/pc-ui/index.ts js/lib/pc-ui/phase0-stubs.ts
git commit -m "feat(phase-0): Solid universal DOM renderer + minimal primitives/Window stubs"
```

---

## Task 11: SES boot lockdown + sandbox-host + module map

**Files:**
- Create: `js/system/boot.ts`, `js/system/sandbox-host.ts`, `js/system/module-map.ts`
- Modify: `index.html`

> Depends on Task 1 gates A+B+D, Task 7.

- [ ] **Step 1: Module map builder.** `js/system/module-map.ts` returns the `{ specifier → moduleNamespace }` map the Compartment uses. Phase 0 maps only `pc-ui` (and a no-op `pc-os/lifecycle` to exercise a `pc-os/*` entry). It imports the host-instantiated modules and exposes their namespaces:

```ts
import * as pcui from "/js/lib/pc-ui/index.ts";

// Endo Compartment moduleMap: specifier → a module namespace object the
// compartment sees as a frozen import. Host-instantiated; the compartment
// shares the host's ONE pc-ui instance (Solid/emotion stay host-realm).
export function buildModuleMap(): Record<string, object> {
  return {
    "pc-ui": pcui,
    "pc-os/lifecycle": { onBeforeQuit: (_h: () => void) => {}, onPageHide: (_h: () => void) => {}, quit: () => {} },
  };
}
```

> The exact Endo wiring (`Compartment` `modules` option vs `importHook` vs `StaticModuleRecord`) is pinned by Task 1's spike. Implement the form the spike proved. If Endo requires module *records* rather than live namespaces, wrap each namespace accordingly.

- [ ] **Step 2: sandbox-host.** `js/system/sandbox-host.ts`:

```ts
import { Compartment } from "/vendor/ses/ses.mjs";
import { buildModuleMap } from "./module-map.ts";

export type AppModule = { App: () => unknown };

// Fetch the app's (transpiled) source, evaluate it inside a Compartment
// with endowments:{} and the pc-ui/pc-os module map. Returns its exports.
export async function loadApp(id: string): Promise<AppModule> {
  const src = await (await fetch(`/js/apps/${id}/index.tsx`)).text(); // SW transpiles → JS
  const compartment = new Compartment(
    /* endowments */ {},
    /* moduleMap   */ buildModuleMap(),
    /* options     */ {},
  );
  // Evaluate as a module — exact API per spike (compartment.import vs evaluate).
  const ns = await compartment.import(`/js/apps/${id}/index.tsx`);
  return ns.namespace as AppModule;
}
```

> **Spike-pinned:** the precise `Compartment` constructor/import shape is whatever Task 1 proved works for ES-module evaluation with a module map. The block above is the intended shape; adjust signatures to the resolved Endo API. The key invariant (from gate B/D): `endowments:{}`, no `document`/`window`/`fetch` reachable inside; only mapped specifiers resolve.

- [ ] **Step 3: boot.** `js/system/boot.ts`:

```ts
import { lockdown } from "/vendor/ses/ses.mjs";
import { loadApp } from "./sandbox-host.ts";
import { mountWidget } from "/js/lib/pc-ui-dom/renderer.ts";
import { makeEmotionInstance } from "/js/lib/pc-ui-dom/emotion-css.ts";

// SW one-time-reload guard: ensure the SW controls the page before any
// .ts/.tsx import fires (first load: SW registers but doesn't control).
async function ensureServiceWorker(): Promise<boolean> {
  if (!("serviceWorker" in navigator)) return true;
  await navigator.serviceWorker.register("/sw.js", { type: "module" });
  if (!navigator.serviceWorker.controller) { location.reload(); return false; }
  return true;
}

async function main() {
  if (!(await ensureServiceWorker())) return; // reloading
  lockdown(/* options pinned by Task 1 spike, e.g. { errorTaming: "unsafe", overrideTaming: "severe" } */);

  const { App } = await loadApp("hello");
  const tree = App();

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const css = makeEmotionInstance(root);
  mountWidget(() => tree as Node, root, css);
}
main();
```

- [ ] **Step 4: Point index.html at boot.** In `index.html`, replace the current JS entry with a single module script: `<script type="module" src="/js/system/boot.ts"></script>` (the SW transpiles it). Remove legacy v1 boot scripts.

- [ ] **Step 5: tsc clean.** Run: `bunx tsc --noEmit`. Expected: exit 0.

- [ ] **Step 6: Commit.**

```bash
git add js/system/boot.ts js/system/sandbox-host.ts js/system/module-map.ts index.html
git commit -m "feat(phase-0): SES lockdown boot + sandbox-host + module map"
```

---

## Task 12: DOM-ban + app-import lint rule (CI)

**Files:**
- Create: `scripts/lint-dom-ban.mjs`
- Test: `scripts/lint-dom-ban.test.mjs`
- Modify: CI config / `package.json` script (whatever runs `tsc --noEmit` today)

> The spec flags oxlint custom-rule support as uncertain; the fallback is a custom AST script. **Use the custom AST script** (deterministic, no new dependency risk). oxlint can be added later if/when it supports the carve-out.

- [ ] **Step 1: Write the failing test** with fixtures encoding the rules (spec §"DOM seams" + §"Test strategy → Lint rules"):

```js
// scripts/lint-dom-ban.test.mjs
import { test, expect } from "bun:test";
import { lintSource } from "./lint-dom-ban.mjs";

const APP = "js/apps/hello/index.tsx";
const SYS = "js/system/boot.ts";

test("flags document.* in app code", () => {
  expect(lintSource("const x = document.querySelector('a');", APP).length).toBeGreaterThan(0);
});
test("allows DOM in js/system", () => {
  expect(lintSource("const x = document.body;", SYS)).toEqual([]);
});
test("allows DOM inside a Webview onLoad callback", () => {
  const code = `Webview({ onLoad: (frameWin) => { frameWin.document.title = 'x'; } });`;
  expect(lintSource(code, APP)).toEqual([]);
});
test("flags DOM in an onLoad that is NOT a Webview prop", () => {
  const code = `Box({ onLoad: () => { document.title = 'x'; } });`;
  expect(lintSource(code, APP).length).toBeGreaterThan(0);
});
test("flags disallowed import from app code", () => {
  expect(lintSource("import x from '../../system/foo.ts';", APP).length).toBeGreaterThan(0);
});
test("allows pc-ui / pc-os imports from app code", () => {
  expect(lintSource("import { Window } from 'pc-ui';\nimport { vfs } from 'pc-os/vfs';", APP)).toEqual([]);
});
```

- [ ] **Step 2: Run, expect fail.** Run: `bun test scripts/lint-dom-ban.test.mjs`. Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `scripts/lint-dom-ban.mjs`. Parse with a TS-aware AST parser (use `sucrase`'s parser export, or the lightweight `@babel/parser` with the `typescript`+`jsx` plugins via bun, or oxc-parser). Walk identifiers; the rule set:
  - **Scope:** only files under `js/apps/**` and `js/lib/{pc-ui,pc-os,pc-os-widgets}/**`. Files under `js/system/**` and `vendor/**` are exempt.
  - **Banned identifiers:** `document`, `window`, `Element`, `HTMLElement`, `Node`, `Range`, `Selection`, `XMLHttpRequest`, `fetch`, `indexedDB`, `localStorage`, `WebSocket`, `Worker`, `eval`, `Function` (as constructor).
  - **Webview carve-out:** a banned reference is allowed if it is lexically inside an arrow/function expression passed as the `onLoad` property of an object literal that is the argument to a `Webview(...)` call. Match by AST shape (CallExpression callee name `Webview` → ObjectExpression arg → property key `onLoad` → function value → body contains the reference), NOT by comment.
  - **Import allowlist** (app files only): bare specifiers must be `pc-ui`, `pc-os/*`, `pc-os-widgets/*`, or a relative import within the same app dir. Reject `../../system/...`, `/js/system/...`, `/vendor/...`.
  - Return an array of `{ file, line, message }`; export `lintSource(code, filePath)` and a `main()` that globs the scoped dirs and exits non-zero on any finding.

- [ ] **Step 4: Run, expect pass.** Run: `bun test scripts/lint-dom-ban.test.mjs`. Expected: all PASS.

- [ ] **Step 5: Wire into CI.** Add to the same place `tsc --noEmit` runs (CI workflow / a `package.json` `"lint"` script): `bun scripts/lint-dom-ban.mjs`. Verify it passes against the current tree (hello-world app is clean).

- [ ] **Step 6: Commit.**

```bash
git add scripts/lint-dom-ban.mjs scripts/lint-dom-ban.test.mjs package.json .github/workflows/*.yml
git commit -m "feat(phase-0): DOM-ban + app-import lint rule (AST checker)"
```

---

## Task 13: Hello-world app + end-to-end Playwright verification

**Files:**
- Create: `js/apps/hello/manifest.ts`, `js/apps/hello/index.tsx`
- Test: `scripts/visual/hello.spec.mjs` (or wherever Playwright specs live)

> This is the phase's acceptance gate: prove `.tsx` → SW transpile → SES compartment → Solid render → Shadow DOM → visible text, with DOM unreachable from the app.

- [ ] **Step 1: Manifest.** `js/apps/hello/manifest.ts`:

```ts
export const manifest = { id: "hello", title: "Hello", icon: "window", kind: "app" as const };
```

- [ ] **Step 2: The app.** `js/apps/hello/index.tsx`:

```tsx
import { Window, Label } from "pc-ui";

export function App() {
  return <Window title="Hello" width={320} height={160}>
    <Label>Hello from a SES compartment 👋</Label>
  </Window>;
}
```

> Note: JSX here compiles (via sucrase) to `jsx(Window, {...})` calls resolving against `/js/lib/pc-ui/jsx-runtime`. Confirm the Phase-0 stub `Window`/`Label` accept the automatic-runtime call shape (props object with `children`); adjust the stubs' signatures to accept `props.children` if the JSX runtime passes children that way rather than as rest args.

- [ ] **Step 3: Write the Playwright spec.** Start `python3 dev-server.py <port>`, launch headless Chromium (`--no-sandbox`), navigate to the page, and assert:

```js
// pierce the app's shadow root, assert the greeting renders
const text = await page.locator("text=Hello from a SES compartment").first();
await expect(text).toBeVisible();
// assert no console errors
// assert DOM unreachable from app: evaluate that App's module can't see document
```

Concretely verify three things:
  1. The greeting text is visible (full pipeline works).
  2. Zero console errors during boot.
  3. **DOM ban holds at runtime:** add a temporary variant app `js/apps/hello-evil/index.tsx` whose `App()` does `(globalThis as any).document` and assert it throws / is `undefined` inside the compartment (proves SES sealed it). Delete the evil app after the assertion, or keep it as a permanent negative test.

- [ ] **Step 4: Run it.** Run the Playwright spec. Expected: all assertions pass. **Capture a screenshot of the rendered hello window and surface it via SendUserFile** (project rule: always screenshot UI work).

- [ ] **Step 5: tsc + lint + bun test all clean.** Run: `bunx tsc --noEmit && bun test && bun scripts/lint-dom-ban.mjs`. Expected: all green.

- [ ] **Step 6: Commit.**

```bash
git add js/apps/hello/ scripts/visual/hello.spec.mjs
git commit -m "feat(phase-0): hello-world app renders through SES + Solid + shadow pipeline"
```

---

## Task 14: First-load SW activation guard (verify in browser)

> Most of this is implemented in Task 11 Step 3 (`ensureServiceWorker`). This task is the explicit verification that the first-load race is handled — a fresh profile must not fire a `.ts` import before the SW controls the page.

- [ ] **Step 1: Verify cold-load.** In a fresh browser context (no SW registered), navigate to the page. Confirm: the page reloads exactly once, then the SW controls it and the hello window renders. Check the Network panel: the second load's `index.tsx` / `boot.ts` responses are `text/javascript` (transpiled), not `text/plain`.

- [ ] **Step 2: Verify warm-load.** Reload again (SW already controlling). Confirm: no extra reload, hello window renders immediately.

- [ ] **Step 3: Document the dev-loop.** Add a short note to `CLAUDE.md` (or a `docs/dev-loop-v2.md`) that the dev server + SW now transpile `.ts`/`.tsx` transparently; the edit→reload loop is unchanged. Commit:

```bash
git add CLAUDE.md
git commit -m "docs(phase-0): note .ts/.tsx SW transpile in dev-loop"
```

---

## Self-review (completed against spec §"Rollout → Phase 0")

- **`.ts`/`.tsx` via SW** → Tasks 2, 3, 14. ✓
- **Vendor sucrase** → Task 2. ✓
- **jsx-runtime re-exporting Solid automatic runtime** → Tasks 5, 8. ✓
- **jsconfig → tsconfig** → Task 4. ✓
- **One-time reload after SW register** → Tasks 11 (impl), 14 (verify). ✓
- **Endo/SES shim at boot** → Tasks 7, 11. ✓
- **sandbox-host minimal: spawn Compartment, load app, mount tree** → Task 11. ✓
- **Solid renderer + per-window emotion + Shadow DOM** → Tasks 9, 10. ✓ (carried-from-branch claim corrected: built fresh, since the discarded files were non-working stubs.)
- **Lint rule (DOM ban + app-import allowlist)** → Task 12. ✓
- **Hello-world app: one Window + one Label in .tsx** → Task 13. ✓
- **Spike items the spec demands resolved before building** → Task 1 (gates A–D), consumed by Tasks 9–11. ✓

**Open risk carried into Phase 1:** the exact Endo `Compartment`/module-map API and Solid universal-renderer option names are confirmed empirically in Tasks 1/10/11 — if the installed library versions differ from the shapes sketched here, adjust signatures (the *contract* — host-realm Solid/emotion, inert widget specs, sealed DOM — is what must hold, not the literal method names).
