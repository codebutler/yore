// App-facing type for the `pc-os/storage` specifier.
//
// The SES module map binds a per-app AppStorage INSTANCE (createStorage(appId))
// to "pc-os/storage", so an app's `import { get, set } from "pc-os/storage"`
// resolves at RUNTIME to that instance's methods. But the bare specifier would
// otherwise type-resolve (via the `pc-os/*` paths wildcard) to storage.ts, which
// exports the `createStorage` FACTORY — not the instance — so the named imports
// failed tsc. A more-specific `paths` entry points "pc-os/storage" here instead,
// declaring exactly what apps import: the instance's methods as named exports.
//
// Mirrors AppStorage in js/lib/pc-os/storage.ts — keep in sync (the runtime
// binding is the source of truth; this only describes its shape to the compiler).
export function get(key: string): string | null;
export function set(key: string, value: string): void;
export function getJson<T = unknown>(key: string): T | null;
export function setJson(key: string, value: unknown): void;
export function remove(key: string): void;
export function clear(): void;
export function subscribe(key: string, handler: (value: string | null) => void): () => void;
