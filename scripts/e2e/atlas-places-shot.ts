/**
 * Atlas Places shots from agent-browser (plan 2026-11-22-atlas-places Task
 * 10): install the Connecticut Places fixture under the real package
 * identity, turn its overlay on, relaunch Atlas so Layers reads it, and put
 * the map at a view. Import it through `agent-browser eval` after the
 * desktop has booted:
 *
 *   bunx agent-browser --session S eval "(async () => {
 *     const s = await import('/scripts/e2e/atlas-places-shot.ts');
 *     return s.openPlaces({ lon: -72.55, lat: 41.45, zoom: 11 });
 *   })()"
 *
 * The install is atlas-street-shot.ts's (offline: the package host is
 * refused, so the unpublished channel falls back to the installed disc).
 */
import type { AtlasContext } from "../../apps/atlas/context.ts";
import { installEdition, scaleForZoom } from "./atlas-street-shot.ts";

const pause = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** The live Atlas window's context, or null. */
export async function atlasContext(): Promise<AtlasContext | null> {
  const apps = await import("../../sdk/system/apps.ts");
  const mod = (await apps.loadAppModule("atlas")) as {
    active?: () => { context: AtlasContext } | null;
  };
  return mod.active?.()?.context ?? null;
}

/** Installs the fixture, turns Places on, (re)launches Atlas at a view. */
export async function openPlaces(view: {
  readonly lon: number;
  readonly lat: number;
  readonly zoom: number;
  readonly width?: number;
  readonly height?: number;
}): Promise<string> {
  await installEdition({ fixture: "/test-fixtures/atlas-places-ct.iso", edition: "atlas-places" });
  // What Layers' Places checkbox remembers (data-source.ts overlayEnabled).
  const { writeSetting } = await import("../../sdk/platform/storage.ts");
  writeSetting("yore.atlas.overlay.atlas-places", "1");
  const apps = await import("../../sdk/system/apps.ts");
  await apps.quitApp("atlas");
  await apps.openApp("atlas");
  const t0 = Date.now();
  let c = await atlasContext();
  while (!c || !c.places.get()) {
    if (Date.now() - t0 > 30000) throw new Error("atlas-places-shot: Places never attached");
    await pause(100);
    c = await atlasContext();
  }
  c.window.setGeometry({
    left: 10,
    top: 10,
    width: view.width ?? 1400,
    height: view.height ?? 830,
  });
  const { worldX, worldY } = await import("../../apps/atlas/store.ts");
  c.engine.restoreView({
    cx: worldX(view.lon),
    cy: worldY(view.lat),
    scale: scaleForZoom(view.zoom),
  });
  return `${c.edition.get()} with Places`;
}
