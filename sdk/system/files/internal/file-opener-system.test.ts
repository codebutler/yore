// What opens a file where the system itself keeps count of it (Linux).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { bindFileOpenersHost } from "../../../platform/file-openers.ts";
import { bindAppRuntime } from "../../apps.ts";
import type { AppRuntime } from "../../apps/internal/app-runtime.ts";
import { dropletFiles } from "../../scripting/internal/droplet-files.ts";
import { candidateAppsFor } from "./file-opener.ts";

const DROPLET = "droplet:Sort";
const FOLDER = "/Home/Library/Scripts/Droplets";
const releases: (() => void)[] = [];
beforeAll(() => {
  const app = (label: string) => ({ label });
  releases.push(
    bindAppRuntime({
      APPS: { scribe: app("Scribe"), text: app("Text"), [DROPLET]: app("Sort") },
    } as unknown as AppRuntime),
    bindFileOpenersHost({
      openers: ({ name }) => (name.endsWith(".wren") ? ["scribe", "text"] : ["text"]),
    }),
  );
});
afterAll(() => {
  for (const release of releases) release();
});
afterEach(() => {
  dropletFiles.clear();
});

/** The apps that open a file marked as made by the droplet, the default first. */
const openers = async (id: string, path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const apps = await candidateAppsFor({ id, name, path, type: "file", creator: DROPLET });
  return apps.map((app) => (app.isDefault ? `${app.id}, the default` : app.id));
};

test("a script's mark counts on the droplet's own file only, whatever the system names", async () => {
  dropletFiles.set(DROPLET, { inode: "own", hidden: false, folder: FOLDER, saved: true });
  expect(await openers("own", `${FOLDER}/Sort.wren`)).toEqual([
    `${DROPLET}, the default`,
    "scribe",
    "text",
  ]);
  for (const path of ["/Home/Documents/Sort.wren", "/Neighbors/Bob/Shared/Sort.wren"])
    expect(await openers("copy", path)).toEqual(["scribe, the default", "text"]);
});

test("a document opens in the app that made it before the ones the system names", async () => {
  expect(await openers("list", "/Home/Documents/sorted.txt")).toEqual([
    `${DROPLET}, the default`,
    "text",
  ]);
});
