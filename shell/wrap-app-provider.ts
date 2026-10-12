// Register installed Wrench projects from the files visible under /Apps.
// The YAML is authoritative; a save updates the registry without replacing
// an already-running VM. Invalid edits leave the previous valid row active.

import { APPS, registerDynamicApp, unregisterDynamicApp } from "../sdk/system/apps.ts";
import { list, patch, readText, stat, watch, write } from "../sdk/system/files.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";

type Installed = { ids: string[]; source: string };
type InstalledFile = {
  path: string;
  id?: string;
  type?: string;
  appId?: string;
  launchable?: boolean;
  label?: string;
  icon?: unknown;
};

type ShippedProject = { path: string; url: string };

export const SHIPPED_WRAP_PROJECTS: readonly ShippedProject[] = [
  {
    path: "/Apps/Accessories/Calc.wrap",
    url: new URL("../apps/calc/calc.wrap", import.meta.url).href,
  },
  {
    path: "/Apps/Accessories/Clock.wrap",
    url: new URL("../apps/clock/clock.wrap", import.meta.url).href,
  },
  ...SAMPLES.filter(
    (sample) => sample.category !== "libraries" && sample.file !== "hello-terminal.wrench",
  ).map((sample) => ({
    path: `/Apps${sample.category === "games" ? "/Games" : sample.file === "life.wrench" || sample.file === "warp.wrench" ? "/Studio" : ""}/${sample.title}.wrap`,
    url: new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url).href,
  })),
];

async function digest(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Install shipped projects as ordinary editable files before registration. */
export async function seedShippedWraps(): Promise<void> {
  const installedKey = "yore.wrap.shipped-installed";
  let remembered: string[] = [];
  try {
    const value = JSON.parse(readLocalStorage(installedKey) ?? "[]");
    if (Array.isArray(value))
      remembered = value.filter((path): path is string => typeof path === "string");
  } catch {
    // A damaged list is rebuilt from the installed files.
  }
  const installed = new Set(remembered);
  for (const { path, url } of SHIPPED_WRAP_PROJECTS) {
    const prior = await stat(path);
    if (!prior && installed.has(path)) continue;
    if (prior && prior.shippedSource !== url) continue;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    const body = await response.text();
    const shippedHash = await digest(body);
    if (prior) {
      // A changed user copy keeps its own bytes. Existing pre-provider seeds
      // have no hash; they were immutable shipped copies, so adopt this one.
      const pristine =
        !prior.shippedHash || (await digest(String(prior.body ?? ""))) === prior.shippedHash;
      if (pristine && prior.shippedHash !== shippedHash) await patch(path, { body, shippedHash });
      installed.add(path);
      continue;
    }
    await write(path, {
      type: "wrap",
      launchable: true,
      creator: "wrench",
      mime: "application/x-yore-wrap",
      body,
      shippedHash,
      shippedSource: url,
    });
    installed.add(path);
  }
  writeLocalStorage(installedKey, JSON.stringify([...installed]));
}

/** Register installed projects by reading the files, regardless of origin. */
export async function startWrapAppProvider(): Promise<() => void> {
  const registered = new Map<string, Installed>();
  let pending = false;
  let scanning = false;
  let disposed = false;

  async function filesUnder(path: string): Promise<InstalledFile[]> {
    const rows = await list(path);
    const files: InstalledFile[] = [];
    for (const row of rows) {
      if (!row.path) continue;
      if (row.type === "folder") files.push(...(await filesUnder(row.path)));
      else if (row.type === "wrap") files.push(row as InstalledFile);
    }
    return files;
  }

  async function scan(): Promise<void> {
    if (scanning) {
      pending = true;
      return;
    }
    scanning = true;
    try {
      do {
        pending = false;
        const files = await filesUnder("/Apps");
        const seen = new Set(files.map((entry) => entry.path));
        for (const [path, old] of registered) {
          if (seen.has(path)) continue;
          for (const id of old.ids) unregisterDynamicApp(id);
          registered.delete(path);
        }
        for (const entry of files) {
          const path = entry.path;
          let source: string;
          try {
            source = await readText(path);
            const old = registered.get(path);
            if (old?.source === source) continue;
            const project = parseProject(source);
            const rows = installedWrapRows(path, project);
            if (rows.length === 0) throw new Error("No app entries declared.");
            const ids = new Set<string>();
            for (const [id] of rows) {
              if (ids.has(id)) throw new Error(`Duplicate app id ${id}.`);
              ids.add(id);
              const other = APPS[id];
              if (other && other.installedPath !== path && !old?.ids.includes(id))
                throw new Error(`App id ${id} belongs to another app.`);
            }
            for (const id of old?.ids ?? []) if (!ids.has(id)) unregisterDynamicApp(id);
            for (const [id, manifest] of rows) registerDynamicApp(id, manifest);
            registered.set(path, { ids: [...ids], source });
            const target =
              project.project.app.entries.find(
                (item) => item.category === "game" && item.kind === "app",
              ) ??
              project.project.app.entries.find(
                (item) => item.id === project.project.defaultTarget,
              ) ??
              project.project.app.entries[0];
            const icon = project.project.icon;
            const iconBase = icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench";
            if (
              entry.appId !== target?.id ||
              !entry.launchable ||
              entry.label !== project.project.name ||
              (entry.icon as { base?: string } | null)?.base !== iconBase
            )
              await patch(path, {
                appId: target?.id,
                launchable: true,
                label: project.project.name,
                icon: { base: iconBase },
              });
          } catch (error) {
            console.error(`[installed-wraps] ${path}:`, error);
          }
        }
      } while (pending && !disposed);
    } finally {
      scanning = false;
    }
  }

  const fileWatch = watch("/Apps", () => void scan());
  await scan();
  return () => {
    disposed = true;
    fileWatch.cancel();
  };
}

export const WRAP_APP_PROVIDER = Object.freeze({
  id: "wrap",
  prepare: seedShippedWraps,
  start: startWrapAppProvider,
});
