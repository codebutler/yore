// boot-progress.ts — pure formatter for the BootProgress asset-download seam
// (backends/backend-types.ts). Turns a progress event into the status-bar
// string the Machines VM window shows while a backend streams its OS image
// (v86 today; qemu-wasm later). DOM-free + headless-importable so it's
// bun-tested (boot-progress.test.ts) per the app rules; index.ts is the one
// consumer.

import type { BootProgress } from "./backends/backend-types.ts";

export type { BootProgress };

/** "downloading linux.iso — 45%" when the length is known, else a running MB
 *  count ("downloading disk.img — 5.0 MB") when the server sent no
 *  Content-Length. Never called for the `done:true` event (index.ts flips
 *  straight to "running" there). */
export function formatBootProgress(p: BootProgress): string {
  const name = p.fileName || "OS image";
  if (p.total && p.total > 0) {
    const pct = Math.min(100, Math.max(0, Math.floor((p.loaded / p.total) * 100)));
    return `downloading ${name} — ${String(pct)}%`;
  }
  return `downloading ${name} — ${(p.loaded / 1048576).toFixed(1)} MB`;
}
