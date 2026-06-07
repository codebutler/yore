// App-facing type for the `pc-os/lifecycle` specifier.
//
// The SES module map binds a per-app Lifecycle INSTANCE (createLifecycle(appId))
// to "pc-os/lifecycle", so an app's `import { quit } from "pc-os/lifecycle"`
// resolves at RUNTIME to that instance's methods. The bare specifier would
// otherwise type-resolve (via the `pc-os/*` paths wildcard) to lifecycle.ts,
// which exports the createLifecycle FACTORY — not the instance — so the named
// imports would fail tsc. A more-specific `paths` entry points here instead.
//
// Mirrors Lifecycle in js/runtime/capabilities/lifecycle.ts — keep in sync (the
// runtime binding is the source of truth; this only describes its shape).
export function quit(): void;
export function show(): void;
export function onOpen(handler: (arg: string) => void): void;
export function launchArg(): string | null;
export function launchNew(arg?: string): void;
export function onBeforeQuit(handler: () => void): void;
export function onPageHide(handler: () => void): void;
