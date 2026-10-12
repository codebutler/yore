// Install shipped Wrench projects and decode editable Wrap files. Shared
// discovery and registry reconciliation live in installed-apps.ts.

import { patch, readText, stat, write, type FileEntry } from "../sdk/system/files.ts";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { installedWrapRows } from "./wrap-app-manifest.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";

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

/** Decode one file into registry rows and a Filer presentation. */
export async function decodeWrapFile(entry: FileEntry) {
  const path = entry.path;
  if (!path) throw new Error("Wrap file has no path.");
  const source = await readText(path);
  const project = parseProject(source);
  const rows = installedWrapRows(path, project);
  if (rows.length === 0) throw new Error("No app entries declared.");
  const target =
    project.project.app.entries.find((item) => item.category === "game" && item.kind === "app") ??
    project.project.app.entries.find((item) => item.id === project.project.defaultTarget) ??
    project.project.app.entries[0];
  const icon = project.project.icon;
  const iconBase = icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench";
  return {
    revision: source,
    rows,
    presentation: {
      appId: target?.id,
      launchable: true,
      label: project.project.name,
      icon: { base: iconBase },
      appError: null,
    },
  };
}
