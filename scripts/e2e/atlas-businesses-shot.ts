/**
 * Atlas Businesses shots from agent-browser (plan 2026-11-22-atlas-businesses
 * Task 8): install the CT 1992 street disc and a Businesses disc under their
 * real package identities, turn the Businesses overlay on, open Atlas on a
 * year's map, and put the map at a view. Import it through `agent-browser
 * eval` after the desktop has booted:
 *
 *   bunx agent-browser --session S eval "(async () => {
 *     const s = await import('/scripts/e2e/atlas-businesses-shot.ts');
 *     return s.openBusinesses({ year: 1997, lon: -72.651, lat: 41.561, zoom: 15 });
 *   })()"
 *
 * `disc` is a served path; the default is the committed synthetic fixture.
 */
import type { AtlasContext } from "../../apps/atlas/context.ts";
import { installEdition, openAtlas, scaleForZoom } from "./atlas-street-shot.ts";

const pause = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

async function atlasContext(): Promise<AtlasContext | null> {
  const apps = await import("../../sdk/system/apps.ts");
  const mod = (await apps.loadAppModule("atlas")) as {
    active?: () => { context: AtlasContext } | null;
  };
  return mod.active?.()?.context ?? null;
}

/** Installs the discs, turns Businesses on, opens `year`'s map at a view. */
export async function openBusinesses(view: {
  readonly year: number;
  readonly lon: number;
  readonly lat: number;
  readonly zoom: number;
  readonly disc?: string;
}): Promise<string> {
  await installEdition({
    fixture: "/test-fixtures/atlas-1992-ct-street.iso",
    edition: "atlas-1992",
  });
  await installEdition({
    fixture: view.disc ?? "/test-fixtures/atlas-businesses-ct.iso",
    edition: "atlas-businesses",
  });
  const { writeSetting } = await import("../../sdk/platform/storage.ts");
  writeSetting("yore.atlas.overlay.atlas-businesses", "1");
  const edition = await openAtlas({ year: view.year });
  const t0 = Date.now();
  let c = await atlasContext();
  while (!c?.businesses.get()) {
    if (Date.now() - t0 > 30000)
      throw new Error("atlas-businesses-shot: Businesses never attached");
    await pause(100);
    c = await atlasContext();
  }
  c.window.setGeometry({ left: 10, top: 10, width: 1400, height: 830 });
  const { worldX, worldY } = await import("../../apps/atlas/store.ts");
  c.engine.restoreView({
    cx: worldX(view.lon),
    cy: worldY(view.lat),
    scale: scaleForZoom(view.zoom),
  });
  return `${edition}, ${String(view.year)}, with Businesses`;
}

/** Moves the timeline to `year` (what the Layers panel's year cursor does). */
export async function setYear(year: number): Promise<string> {
  const c = await atlasContext();
  if (!c) throw new Error("atlas-businesses-shot: no Atlas window");
  const choice = { map: "year", year } as const;
  c.mapChoice.set(choice);
  await c.engine.showChoice(choice, { install: false });
  return `year ${String(year)}`;
}

/** Opens the card for the business nearest a point (What's Here?). */
export async function whatsHere(lon: number, lat: number): Promise<string> {
  const c = await atlasContext();
  if (!c) throw new Error("atlas-businesses-shot: no Atlas window");
  c.engine.showCallout({ lon, lat });
  return "shown";
}
