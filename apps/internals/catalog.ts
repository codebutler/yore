// catalog.ts — the Internals row builders that read the LIVE app-registry /
// url-schemes / vfs service modules (Processes, Catalog, File System tabs).
// Split out from store.ts because these modules pull in DOM-touching
// transitive deps (sdk/system/keyboard.js et al.) that can't load headless — so this
// file is exercised via Playwright, not bun test, while store.ts's pure
// formatting/tree/filter helpers stay leaf-module-light and unit-tested.

import { APPS, listRunningProcesses, listActiveServices } from "../../sdk/system/apps.ts";
import { listSchemes, appForScheme } from "../../sdk/system/urls.ts";
import { listMounts as listVfsMounts } from "../../sdk/system/files.ts";
import { explicitSchemes, schemeIsExplicit, type AppManifest } from "./store.ts";

type AppsCatalog = Record<string, AppManifest>;
const appsCatalog: AppsCatalog = APPS;

// ── Processes tab ─────────────────────────────────────────────────────────

export interface ProcessRow {
  id: string;
  label: string;
  icon: string | null;
  kind: string;
  isVisual: boolean;
  windowCount: number;
  hasTray: boolean;
  isService: boolean;
  serviceQuit?: () => void;
}

export function listProcessRows(): ProcessRow[] {
  const apps = listRunningProcesses() as Array<{
    id: string;
    label: string;
    icon: string | null;
    kind: string;
    isVisual: boolean;
    windowCount: number;
    hasTray: boolean;
  }>;
  const services = listActiveServices() as Array<{
    id: string;
    label: string;
    quit: () => void;
  }>;
  return [
    ...apps.map((a) => ({ ...a, isService: false }) as ProcessRow),
    ...services.map(
      (s) =>
        ({
          id: "service:" + s.id,
          label: s.label,
          icon: null,
          kind: "service",
          isVisual: false,
          windowCount: 0,
          hasTray: false,
          isService: true,
          serviceQuit: s.quit,
        }) as ProcessRow,
    ),
  ];
}

export function processSummary(rows: ProcessRow[]): string {
  const apps = rows.filter((r) => !r.isService);
  const services = rows.filter((r) => r.isService);
  const appStr = `${String(apps.length)} process${apps.length === 1 ? "" : "es"}`;
  const svcStr = services.length
    ? `, ${String(services.length)} service${services.length === 1 ? "" : "s"}`
    : "";
  return `${appStr}${svcStr} running.`;
}

// ── Catalog tab (Apps / File types / URL schemes) ─────────────────────────

export interface CatalogAppRow {
  id: string;
  icon: string | null;
  label: string;
  kind: string;
  category: string;
  opensStr: string;
  schemesStr: string;
}
export function catalogAppRows(): CatalogAppRow[] {
  return Object.keys(appsCatalog)
    .sort()
    .map((id) => {
      const app = appsCatalog[id];
      if (app === undefined) throw new Error(`Missing app manifest: ${id}`);
      return {
        id,
        icon: app.icon || null,
        label: app.label || id,
        kind: app.kind || "",
        category: app.category || "",
        opensStr: Array.isArray(app.opens) ? app.opens.join(", ") : "",
        schemesStr: explicitSchemes(app),
      };
    });
}

export function collectFileTypeHandlers(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, app] of Object.entries(appsCatalog)) {
    if (!Array.isArray(app.opens)) continue;
    for (const t of app.opens) {
      let ids = out.get(t);
      if (!ids) {
        ids = [];
        out.set(t, ids);
      }
      ids.push(id);
    }
  }
  return out;
}

export interface FileTypeRow {
  type: string;
  handler: string;
  others: string;
}
export function fileTypeRows(): FileTypeRow[] {
  const handlers = collectFileTypeHandlers();
  return [...handlers.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([type, ids]) => {
      const handler = ids[0];
      if (handler === undefined) throw new Error(`Missing handler for file type: ${type}`);
      return { type, handler, others: ids.slice(1).join(", ") };
    });
}

export interface SchemeRow {
  scheme: string;
  handler: string;
  source: "declared" | "implicit" | "";
}
export function schemeRows(): SchemeRow[] {
  return listSchemes()
    .slice()
    .sort()
    .map((scheme) => {
      const appId = appForScheme(scheme);
      const explicit = !!(appId && schemeIsExplicit(appsCatalog[appId], scheme));
      return {
        scheme: scheme + ":",
        handler: appId || "",
        source: appId ? (explicit ? "declared" : "implicit") : "",
      };
    });
}

export function catalogFooter(): string {
  const appCount = Object.keys(appsCatalog).length;
  const typeCount = collectFileTypeHandlers().size;
  const schemeCount = listSchemes().length;
  return (
    `${String(appCount)} app${appCount === 1 ? "" : "s"} · ` +
    `${String(typeCount)} file type${typeCount === 1 ? "" : "s"} · ` +
    `${String(schemeCount)} URL scheme${schemeCount === 1 ? "" : "s"}`
  );
}

// ── File System tab (VFS mounts) ───────────────────────────────────────────

export interface VfsMountRow {
  path: string;
  backend: string;
  /** "yes" | "no" | "partial" — listVfsMounts()'s own vocabulary. */
  writable: string;
}
export function vfsMountRows(): VfsMountRow[] {
  return (listVfsMounts() as VfsMountRow[]).slice().sort((a, b) => a.path.localeCompare(b.path));
}
export function vfsFooter(mounts: VfsMountRow[]): string {
  const backendCount = mounts.filter((m) => m.backend !== "listing").length;
  const listingCount = mounts.length - backendCount;
  return `${String(mounts.length)} mount${mounts.length === 1 ? "" : "s"} · ${String(backendCount)} backend · ${String(listingCount)} listing`;
}
