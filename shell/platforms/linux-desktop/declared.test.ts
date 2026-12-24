import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  declarationsOf,
  linuxManifest,
  packagedAppIds,
} from "../../../scripts/native/linux/build-apps.ts";
import {
  appDesktopFile,
  extensionType,
  openedTypes,
} from "../../../scripts/native/linux/desktop-files.ts";
import { desktopEntryText } from "../../../sdk/platform/native/linux/desktop-entry.ts";
import { bindRemoteAppsHost, type RemoteAppCall } from "../../../sdk/platform/remote-apps.ts";
import type { AppManifest } from "../../../sdk/system/apps.ts";
import { appFileActions } from "../../../sdk/system/files/internal/file-handlers.ts";
import { scriptEntry, startLinuxPrograms } from "./programs.ts";

const releases: (() => void)[] = [];
afterEach(() => {
  for (const release of releases.splice(0)) release();
});

const SYSTEM = new Map([
  ["txt", "text/plain"],
  ["png", "image/png"],
]);

/** The apps `ids` as the desktop knows them once they are installed. */
function installed(ids: readonly string[], more: (data: string) => void = () => {}) {
  const data = mkdtempSync(join(tmpdir(), "yore-declared-"));
  const config = join(data, "config");
  mkdirSync(join(data, "applications"));
  mkdirSync(join(data, "mime/text"), { recursive: true });
  writeFileSync(join(data, "mime/globs2"), "50:text/plain:*.txt\n");
  for (const id of ids) {
    const declared = declarationsOf(id);
    const dictionary = join(data, `${id}.json`);
    if (declared) writeFileSync(dictionary, JSON.stringify(declared));
    writeFileSync(
      join(data, `applications/computer.yore.${id}.desktop`),
      appDesktopFile({ ...linuxManifest(id), ...(declared ? { dictionary } : {}) }, SYSTEM),
    );
  }
  more(data);
  const apps = new Map<string, AppManifest>();
  const programs = startLinuxPrograms({
    dataFolders: [data],
    configFolders: [config],
    neighbors: "/run/user/1000/yore/neighbors",
    environment: () => ({ PATH: join(data, "bin") }),
    activationToken: () => "",
    register: (id, manifest) => void apps.set(id, manifest),
    unregister: (id) => void apps.delete(id),
  });
  releases.push(() => {
    programs.dispose();
    rmSync(data, { recursive: true, force: true });
  });
  const app = (id: string) => {
    const found = apps.get(id);
    if (!found) throw new Error(`no ${id}`);
    return found;
  };
  return { app, programs, config };
}

/** Yore's apps in processes of their own: what each is asked. */
function elsewhere(answer: (id: string, call: RemoteAppCall) => unknown) {
  const running = new Set<string>();
  const started: string[] = [];
  releases.push(
    bindRemoteAppsHost({
      place: () => "elsewhere",
      running: (ids) => Promise.resolve(new Set(ids.filter((id) => running.has(id)))),
      start(id, told) {
        started.push(`${id} ${told ? "told" : "shown"}`);
        running.add(id);
        return Promise.resolve();
      },
      call: (id, call) => Promise.resolve({ value: answer(id, call) }),
      kill: () => Promise.resolve(),
    }),
  );
  return started;
}

test("every app's new document opens in that app, by its name alone", () => {
  let made = 0;
  for (const id of packagedAppIds()) {
    const creates = (declarationsOf(id)?.["creates"] ?? []) as {
      type: string;
      defaultName: string;
      byApp?: boolean;
    }[];
    for (const { type, defaultName, byApp } of creates) {
      if (type === "folder") continue;
      made++;
      const extension = /\.([a-z0-9]+)$/i.exec(defaultName)?.[1] ?? "none";
      if (!byApp)
        expect([id, openedTypes(linuxManifest(id), SYSTEM)]).toEqual([
          id,
          expect.arrayContaining([extensionType(extension, SYSTEM)]) as unknown,
        ]);
    }
  }
  expect(made).toBeGreaterThan(7);
});

test("New knows a new document's type, and asks the app that makes its own", async () => {
  const calls: unknown[] = [];
  const started = elsewhere((id, call) => {
    calls.push([id, call]);
    return "/home/u/Stickies/Sticky 1.txt";
  });
  const { app } = installed(["brush", "page", "stickies", "filer"]);
  expect(app("page").creates).toEqual([
    {
      label: "Page",
      type: "page",
      defaultName: "New Page.page",
      defaultRecord: { type: "page", body: "<p></p>" },
    },
  ]);
  expect(app("filer").creates?.[0]?.defaultName).toBe("New Folder");
  const picture = app("brush").creates?.[0];
  expect(picture?.defaultName).toBe("New Image.png");
  expect(String(picture?.defaultRecord?.["body"])).toStartWith("data:image/png;base64,");
  const sticky = app("stickies").creates?.[0];
  expect(await sticky?.create?.("/home/u/Desktop", { x: 1, y: 2 })).toBe(
    "/home/u/Stickies/Sticky 1.txt",
  );
  expect(started).toEqual(["stickies told"]);
  expect(calls).toEqual([
    ["stickies", { operation: "create", args: ["Sticky", "/home/u/Desktop", { x: 1, y: 2 }] }],
  ]);
});

test("an app's own rows are on the files it says, and it does the work", async () => {
  const calls: unknown[] = [];
  elsewhere((id, call) => {
    calls.push([id, call]);
    return null;
  });
  const { app } = installed(["archiver", "calendar"]);
  const rows = (id: string, path: string) =>
    appFileActions(app(id), {
      type: "file",
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
    }).map(({ label }) => label);
  expect(rows("archiver", "/home/u/a.zip")).toEqual(["Extract"]);
  expect(rows("archiver", "/home/u/a.txt")).toEqual([]);
  // A neighbor's folders are not at /Neighbors here.
  expect(rows("calendar", "/run/user/1000/yore/neighbors/ada/Shared/home.ics")).toEqual([
    "Subscribe in Calendar",
  ]);
  expect(rows("calendar", "/home/u/home.ics")).toEqual([]);
  const archiver = (await app("archiver").module()).create?.(null as never);
  await archiver?.runFileAction?.("extract", { entry: { path: "/home/u/a.zip" } });
  expect(calls).toEqual([
    ["archiver", { operation: "fileAction", args: ["extract", { path: "/home/u/a.zip" }] }],
  ]);
});

test("an app made in Wrench opens there by the file it is", () => {
  const { app } = installed([], (data) => {
    for (const [name, extra] of [
      ["mine", { "X-Yore-Source": "id-1" }],
      ["other", {}],
    ] as const)
      writeFileSync(
        join(data, `applications/computer.yore.wap.${name}.desktop`),
        desktopEntryText({ name, exec: ["yore-wap", `/home/u/.local/bin/${name}`, "%U"], extra }),
      );
  });
  expect(
    app("wap.mine")
      .contextItems?.()
      .map(({ label }) => label),
  ).toEqual(["Open in Wrench"]);
  expect(app("wap.other").contextItems).toBeUndefined();
});

test("a kind of file goes by its name in the system, and keeps the program chosen for it", () => {
  const { programs, config } = installed(["text", "wrench"], (data) => {
    writeFileSync(join(data, "mime/text/plain.xml"), "<comment>plain text document</comment>");
  });
  expect(programs.kindOf({ name: "what" })).toBeNull();
  expect(programs.kindOf({ name: "what", mime: "application/octet-stream" })).toBeNull();
  const kind = programs.kindOf({ name: "a.txt" });
  expect(kind?.label).toBe("plain text document");
  expect(programs.openers({ name: "a.txt" })[0]).toBe("text");
  kind?.openWith("wrench");
  expect(readFileSync(join(config, "mimeapps.list"), "utf8")).toContain(
    "text/plain=computer.yore.wrench.desktop;",
  );
  expect(programs.openers({ name: "a.txt" })[0]).toBe("wrench");
  expect(existsSync(join(config, "mimeapps.list.yore-new"))).toBe(false);
});

test("a script is a program of its own, whatever its name", () => {
  const entry = scriptEntry('/home/u/100% "mine".wren');
  expect(entry.id).toBe("computer.yore.wap.100-mine-.wren");
  expect(entry.name).toBe('100% "mine"');
});
