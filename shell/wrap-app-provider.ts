// Install shipped Wrench projects and decode editable Wrap files. Shared
// discovery and registry reconciliation live in installed-apps.ts.

import {
  copy,
  mkdir,
  patch,
  readText,
  remove,
  stat,
  write,
  type FileEntry,
} from "../sdk/system/files.ts";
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
  {
    path: "/Apps/Internet/Telnet.wrap",
    url: new URL("../apps/telnet/telnet.wrap", import.meta.url).href,
  },
  ...SAMPLES.filter((sample) => sample.category === "games").map((sample) => ({
    path: `/Apps/Games/${sample.title}.wrap`,
    url: new URL(`../apps/wrench/samples/${sample.file}`, import.meta.url).href,
  })),
];

// Previous releases installed the non-game examples as apps. Keep this
// migration scoped to those exact shipped paths and sources, so a user app
// with the same name is never removed.
const RETIRED_EXAMPLES: readonly [string, string][] = [
  ["Telnet", "telnet"],
  ["Teapot", "teapot"],
  ["Hello", "hello"],
  ["Bill Splitter", "bill-splitter"],
  ["Stopwatch", "stopwatch"],
  ["Countdown", "countdown"],
  ["Address Book", "address-book"],
  ["Analog Clock", "analog-clock"],
  ["Life", "life"],
  ["Warp", "warp"],
  ["Bouncing Shapes", "bouncing-shapes"],
  ["Oscilloscope", "oscilloscope"],
  ["Dinner Review", "dinner-review"],
  ["Drag and Drop", "drag-and-drop"],
  ["Glyph Finder", "glyph-finder"],
  ["Beat Box", "beat-box"],
  ["Tasks (Form)", "tasks-form"],
  ["Tasks (Code)", "tasks-code"],
  ["Front Porch", "front-porch"],
  ["Shelf", "shelf"],
  ["Desk Setup", "desk-setup"],
  ["Chat Room", "chat-room"],
  ["Hashtag Wall", "hashtag-wall"],
  ["Note to Self", "note-to-self"],
  ["Signature", "signature"],
  ["Notes", "notes"],
  ["Sketchbook", "sketchbook"],
  ["Flashcards", "flashcards"],
  ["Ledger", "ledger"],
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
  for (const [title, source] of RETIRED_EXAMPLES) {
    const path = `/Apps${source === "life" || source === "warp" ? "/Studio" : ""}/${title}.wrap`;
    const prior = await stat(path);
    if (
      typeof prior?.shippedSource === "string" &&
      prior.shippedSource.endsWith(`/apps/wrench/samples/${source}.wrench`)
    ) {
      const edited =
        prior.shippedHash && (await digest(String(prior.body ?? ""))) !== prior.shippedHash;
      if (edited) {
        const folder = "/Home/Documents/Wrench/Retired Examples";
        await mkdir("/Home/Documents/Wrench");
        await mkdir(folder);
        let destination = `${folder}/${title}.wrap`;
        for (let suffix = 2; await stat(destination); suffix++)
          destination = `${folder}/${title} (${suffix}).wrap`;
        await copy(path, destination);
        await remove(path);
      } else await remove(path);
    }
    installed.delete(path);
  }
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
