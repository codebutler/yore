import { afterEach, expect, spyOn, test } from "bun:test";
import * as openers from "../../sdk/platform/file-openers.ts";
import * as files from "../../sdk/system/files.ts";
import { dropOpener, isScript } from "./droplets.ts";

const ran: string[] = [];
const host = spyOn(openers, "fileOpenersHost");
const folder = spyOn(files, "folder").mockImplementation((name) => `/home/u/${name}`);
afterEach(() => {
  ran.length = 0;
  host.mockReset();
});

/** A computer with real files, where a script is a program of its own. */
const real = () =>
  host.mockReturnValue({
    runScript: (path: string, dropped: readonly string[]) => {
      ran.push([path, ...dropped].join());
      return Promise.resolve();
    },
  } as unknown as ReturnType<typeof openers.fileOpenersHost>);

const SCRIPT = { type: "file", name: "Resize.wren", path: "/home/u/Desktop/Resize.wren" };

test("where files are real a script is known by its name, and takes what is dropped on it", async () => {
  real();
  expect(isScript(SCRIPT)).toBe(true);
  await dropOpener(SCRIPT)?.(["/home/u/a.png"]);
  expect(ran).toEqual(["/home/u/Desktop/Resize.wren,/home/u/a.png"]);
  expect(dropOpener({ ...SCRIPT, name: "Resize.txt" })).toBeNull();
});

test("a script in the Trash takes nothing", () => {
  real();
  expect(dropOpener({ ...SCRIPT, path: "/home/u/trash/Resize.wren" })).toBeNull();
});

test("elsewhere only a droplet the user saved takes drops", () => {
  host.mockReturnValue(null);
  expect(isScript(SCRIPT)).toBe(false);
  expect(dropOpener({ ...SCRIPT, type: "wren", creator: "droplet:resize" })).toBeNull();
  expect(folder).toHaveBeenCalled();
});
