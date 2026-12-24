import { DIRECTIONS_KIND } from "./letter-kind.ts";
import { CREDITS } from "../../sdk/system/apps/credits.ts";
import { ALL_EDITIONS, editionDescription } from "./catalog.ts";

async function removeStreetIndexes(id: string): Promise<void> {
  const { opfsStreetStore } = await import("./street-store.ts");
  await opfsStreetStore()?.prune([id]);
}

// The discs that serve every year, as the Setup wizard lists them.
const EXTRAS = [
  {
    id: "atlas-data",
    label: "Detailed map",
    description:
      "Natural Earth: sharper states, counties, highways and towns for the built-in map.",
  },
  {
    id: "atlas-places",
    label: "Places & elevation",
    description:
      "GNIS places with their census populations, National Register sites and the ETOPO1 elevation grid.",
  },
  {
    id: "atlas-businesses",
    label: "Businesses",
    description: "Business listings from the 1995–2002 phone directories, placed on the streets.",
  },
  {
    id: "atlas-cshapes",
    label: "Historical borders and capitals",
    description:
      "CShapes 2.0 (Schvitz et al.), 1886–2019. Annual national boundaries and searchable capitals. CC BY-NC-SA 4.0.",
  },
  {
    id: "atlas-history",
    label: "History",
    description:
      "Railroads, canals and steamboat rivers, historic county lines, Interstates by year and former places.",
  },
  {
    id: "atlas-japan-boundaries",
    label: "Japan municipal boundaries",
    description: "MLIT’s historical limits of Japan’s cities, towns and villages, 1920–2023.",
  },
  {
    id: "atlas-terrain",
    label: "Terrain",
    description: "Natural Earth 1:10m land, water and rivers, worldwide.",
  },
  {
    id: "atlas-topo",
    label: "Historical topo",
    description: "USGS Historical Topographic Map Collection (1:250,000) raster backdrop.",
  },
  {
    id: "atlas-hydro",
    label: "Hydrography",
    description: "USGS NHD: every stream, river and lake in the US.",
  },
];

export const manifest = {
  label: "Atlas",
  kind: "app",
  category: "reference",
  icon: "px-earth",
  fileIcon: "px-earth",
  // Trips (.trip): one window per trip (index.ts's document kind).
  opens: ["trip"],
  // Mail Directions… letters: Mail previews them with Atlas's card (mail-card.ts).
  mailKinds: [DIRECTIONS_KIND],
  description:
    "Road atlas of the continental US — pan/zoom, find, pushpins, and highway directions with mileage.",
  credits: [CREDITS.atlasTiles, CREDITS.atlasData],
  keywords: [
    "map",
    "atlas",
    "atlas",
    "route",
    "directions",
    "trip",
    "highway",
    "city",
    "navigation",
    "pushpin",
    "trips",
  ],
  help: "apps/atlas/help.md",
  // The detailed map, the overlays and the road map editions ship as OPTIONAL
  // on-demand disc packages (issue #288 mechanism): Atlas runs fine on the
  // tiny vendored base map (us.json), and the user opts into "Atlas Data"
  // (Natural Earth), an overlay or a TIGER/Line year from the Layers panel.
  // Installed on demand — never forced on launch — and listed in Add/Remove
  // Programs. The Setup wizard shows them as a component tree: one row per
  // year under "Street maps", the discs for every year under "Extras".
  packages: [
    // One optional disc per catalog edition (catalog.ts), in year order.
    ...ALL_EDITIONS.map((e) => ({
      id: e.id,
      optional: true as const,
      label: e.mapLabel ?? String(e.year),
      group: "Street maps",
      description: editionDescription(e),
      onRemove: removeStreetIndexes,
    })),
    ...EXTRAS.map((x) => ({ ...x, optional: true as const, group: "Extras" })),
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
