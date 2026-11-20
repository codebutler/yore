/**
 * Atlas TIGER edition shots from agent-browser: install a fixture disc as an
 * edition, show it, and put the map at an exact view. Import it through
 * `agent-browser eval` after the desktop has booted (the street-format visual
 * parity check, plan 2026-11-18-atlas-compact-disc Task 11):
 *
 *   bunx agent-browser --session S eval "(async () => {
 *     const s = await import('/scripts/e2e/atlas-street-shot.ts');
 *     await s.installEdition({ fixture: '/test-fixtures/atlas-1992-ct-street.iso', edition: 'atlas-1992' });
 *     await s.openAtlas({ year: 1992 });
 *     return s.setView({ lon: -72.685, lat: 41.765, scale: s.scaleForZoom(10) });
 *   })()"
 *
 * The install steps are `scripts/e2e/atlas-vintage-shot.mjs`'s, ported: the
 * disc is installed under the edition's real package identity, offline (the
 * package host is refused, so the channel falls back to the installed disc).
 * The disc's own bytes are whatever `fixture` holds, so a street-format disc
 * may stand in for a pmtiles one (or a Wyoming disc for a Connecticut one).
 */
import type { AtlasContext } from "../../apps/atlas/context.ts";
import type { InstallerUI } from "../../sdk/system/packages/internal/install.ts";

/** The view a shot is taken at: a centre and the map's px per world unit. */
export interface ShotView {
  readonly lon: number;
  readonly lat: number;
  readonly scale: number;
}

const PROJECTION_K = Math.cos((38 * Math.PI) / 180);

/** The map scale (px per world unit, map-canvas.ts) whose road zoom
 *  (street-draw.ts `zoomFor`) is `z`: 256 · 2^z px span 360° of longitude. */
export function scaleForZoom(z: number): number {
  return Math.min(60000, (256 * 2 ** z) / (360 * PROJECTION_K));
}

/** Refuses the package host, so a channel lookup falls back to the
 *  installed disc instead of a live pointer. Idempotent. */
export function offline(): void {
  const w = globalThis as typeof globalThis & { __atlasShotOffline?: boolean };
  if (w.__atlasShotOffline) return;
  w.__atlasShotOffline = true;
  const fetch0 = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.includes("workers.dev") ? Promise.reject(new Error("offline")) : fetch0(input, init);
  };
}

/** Installs `fixture` (a path the dev server serves) as `edition`'s disc
 *  and returns where it mounted (ejected again: Atlas mounts it itself). */
export async function installEdition(opts: {
  readonly fixture: string;
  readonly edition: string;
}): Promise<string> {
  offline();
  const { installCore } = await import("../../sdk/system/packages/internal/install.ts");
  const { verifyBytes, sha256Hex } = await import("../../sdk/system/packages/internal/verify.ts");
  const { getPackage } = await import("../../sdk/system/packages/internal/registry.ts");
  const vfs = await import("../../sdk/system/files.ts");
  const { mountIso, ejectIso } = await import("../../sdk/system/files/internal/iso-mount.ts");
  const reg = getPackage(opts.edition);
  const url = location.origin + opts.fixture;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${opts.fixture}: HTTP ${String(res.status)}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // A disc already there is replaced (installCore keeps a current one).
  const iso = `/Home/Library/Discs/${String(reg.isoName)}`;
  if (await vfs.stat(iso)) await vfs.remove(iso);
  const entry = {
    pkgId: opts.edition,
    title: reg.title,
    isoName: reg.isoName,
    url,
    bytes: buf.length,
    sha256: await sha256Hex(buf),
    version: reg.version,
    volumeName: reg.volumeName,
  };
  const mkdirp = async (dir: string): Promise<void> => {
    let at = "";
    for (const part of dir.split("/").filter(Boolean)) {
      at += "/" + part;
      if (!(await vfs.stat(at))) await vfs.mkdir(at);
    }
  };
  const ui: InstallerUI = {
    chooseComponents: (o) => Promise.resolve(o.components.map((c) => c.pkgId)),
    begin: () => Promise.resolve({ signal: new AbortController().signal }),
    progress() {},
    fail: () => Promise.resolve("cancel"),
    finish: () => Promise.resolve(),
  };
  const mp = await installCore(entry, {
    stat: vfs.stat,
    mkdirp,
    write: vfs.write,
    mountIso,
    verify: verifyBytes,
    ui,
  });
  ejectIso(mp);
  return mp;
}

/** The front Atlas window's context (null while none is open). */
async function atlasContext() {
  const apps = await import("../../sdk/system/apps.ts");
  const mod = (await apps.loadAppModule("atlas")) as {
    active?: () => { context: AtlasContext } | null;
  };
  return mod.active?.()?.context ?? null;
}

const pause = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** (Re)launches Atlas, so it reads the package catalog the installs just
 *  changed, and shows `year`'s edition. Resolves once the map is mounted. */
export async function openAtlas(opts: { readonly year: number }): Promise<string> {
  offline();
  const apps = await import("../../sdk/system/apps.ts");
  await apps.quitApp("atlas");
  await apps.openApp("atlas");
  const t0 = Date.now();
  let c = await atlasContext();
  while (!c) {
    if (Date.now() - t0 > 30000) throw new Error("atlas-street-shot: no Atlas window");
    await pause(100);
    c = await atlasContext();
  }
  // What the Layers panel's year cursor does when it settles.
  // A fresh window first loads the stored choice (the built-in map), which
  // supersedes a choice shown before it lands: ask again until it holds.
  const choice = { map: "year", year: opts.year } as const;
  c.mapChoice.set(choice);
  for (;;) {
    await c.engine.showChoice(choice, { install: false });
    await pause(500);
    if (c.edition.get().startsWith("atlas-")) return c.edition.get();
    if (Date.now() - t0 > 30000)
      throw new Error(`atlas-street-shot: ${String(opts.year)} never showed`);
  }
}

/** Puts the map at `view` exactly. */
export async function setView(view: ShotView): Promise<string> {
  const c = await atlasContext();
  if (!c) throw new Error("atlas-street-shot: no Atlas window");
  const { worldX, worldY } = await import("../../apps/atlas/store.ts");
  c.engine.restoreView({ cx: worldX(view.lon), cy: worldY(view.lat), scale: view.scale });
  return `${c.edition.get()} at ${String(view.lon)}, ${String(view.lat)} scale ${view.scale.toFixed(1)}`;
}
