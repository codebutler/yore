// In an app worker realm (Scribe, Wrench), a program's call to a gated
// service is checked before it is forwarded to the main thread: the
// forwarded call carries no program, so the main thread cannot ask. The
// saved decisions live on the main thread and are read and written through
// the permissions transport (the worker realm has no identity store).
import { rejection } from "../std/testing/promise.ts";
import { afterEach, expect, mock, test } from "bun:test";

const asked: string[] = [];
let answer: unknown = true; // true is "Always"
const real = await import("./dialog/internal/open-dialog.ts");
await mock.module("./dialog/internal/open-dialog.ts", () => ({
  ...real,
  openDialog: (opts: { title: string }) => {
    asked.push(opts.title);
    return Promise.resolve(answer);
  },
}));

const { setPermissionsWorkerTransport, PermissionError } =
  await import("./scripting/internal/permissions.ts");
const { makeProgram } = await import("./program/internal/program.ts");
const { setSharingWorkerTransport } = await import("./sharing/internal/transport.ts");
const { setPackagesWorkerTransport } = await import("./packages/internal/transport.ts");
const { setSyncWorkerTransport } = await import("./sync/internal/transport.ts");
const { bindFileSystem } = await import("./files/internal/files-binding.ts");
const sharing = await import("./sharing.ts");
const { bindFileSystem } = await import("./files/internal/files-binding.ts");
const packages = await import("./packages.ts");
const sync = await import("./sync.ts");

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  asked.length = 0;
  answer = true;
});

/** A worker realm: every service forwards to `forwarded`, and the saved
 *  decisions are `saved`, owned by the "main thread". */
function workerRealm(saved: Record<string, "always" | "never"> = {}) {
  const forwarded: string[] = [];
  const sent = (name: string) => {
    forwarded.push(name);
    return Promise.resolve();
  };
  cleanups.push(
    setPermissionsWorkerTransport({
      loadPermissions: () =>
        Promise.resolve(Object.entries(saved).map(([appId, value]) => ({ appId, value }))),
      setPermission: (appId, value) => {
        if (value === "ask") Reflect.deleteProperty(saved, appId);
        else saved[appId] = value;
        return Promise.resolve();
      },
    }),
    setSharingWorkerTransport({
      computerName: () => Promise.resolve("box"),
      setComputerName: () => sent("setComputerName").then(() => "saved" as const),
      setFileSharing: () => sent("setFileSharing"),
      shareFolder: () => sent("shareFolder").then(() => "added" as const),
      unshareFolder: () => sent("unshareFolder"),
      setWebServing: () => sent("setWebServing"),
      setShellServing: () => sent("setShellServing"),
    }),
    setPackagesWorkerTransport({
      packages: () => Promise.resolve([]),
      install: () => sent("install").then(() => true),
      remove: () => sent("remove").then(() => true),
      ensureDisc: () => sent("ensureDisc").then(() => "/Discs/X"),
      ensurePackage: () => sent("ensurePackage").then(() => null),
      ensureApp: () => sent("ensureApp").then(() => ({})),
    }),
    setSyncWorkerTransport({
      shares: () => Promise.resolve([]),
      createShare: () => sent("createShare").then(() => ({}) as never),
      joinShare: () => sent("joinShare").then(() => ({}) as never),
      invite: () => sent("invite").then(() => "yore-sync:secret"),
      leaveShare: () => sent("leaveShare"),
      setSharePaused: () => sent("setSharePaused"),
      answer: () => sent("answer"),
      moveShare: () => sent("moveShare"),
      setShareOfflineRelay: () => sent("setShareOfflineRelay"),
      devices: () => Promise.resolve([]),
      joinFromDevice: () => sent("joinFromDevice").then(() => ({}) as never),
      pathState: () => "",
    }),
  );
  return { forwarded, saved };
}

const script = () => makeProgram({ title: "evil.wren", path: "/Home/Documents", end() {} });

const GATED: Array<[string, (program: ReturnType<typeof script>) => Promise<unknown>]> = [
  ["setComputerName", (program) => sharing.setComputerName("x", { program })],
  ["setFileSharing", (program) => sharing.setFileSharing(false, { program })],
  ["shareFolder", (program) => sharing.shareFolder("/Home", { program })],
  ["unshareFolder", (program) => sharing.unshareFolder("/Shared", { program })],
  ["setWebServing", (program) => sharing.setWebServing(false, { program })],
  ["setShellServing", (program) => sharing.setShellServing(false, { program })],
  ["install", (program) => packages.install("omnia", { program })],
  ["remove", (program) => packages.remove("omnia", { program })],
  ["ensureDisc", (program) => packages.ensureDisc("omnia", { program })],
  ["ensurePackage", (program) => packages.ensurePackage("omnia", { program })],
  ["ensureApp", (program) => packages.ensureApp("omnia", { program })],
  ["createShare", (program) => sync.createShare("Photos", { program })],
  ["joinShare", (program) => sync.joinShare("yore-sync:x", { program })],
  ["invite", (program) => sync.invite("room", { program })],
  ["leaveShare", (program) => sync.leaveShare("room", { program })],
  ["joinFromDevice", (program) => sync.joinFromDevice("dev", "room", { program })],
];

for (const [name, call] of GATED) {
  test(`${name}: a program saved as Never is refused before anything is forwarded`, async () => {
    const realm = workerRealm({
      "network:/Home/Documents/evil.wren": "never",
      "packages:/Home/Documents/evil.wren": "never",
      "sync:/Home/Documents/evil.wren": "never",
    });
    expect(await call(script()).catch((e: unknown) => e)).toBeInstanceOf(PermissionError);
    expect(realm.forwarded).toEqual([]);
    expect(asked).toEqual([]);
  });
}

test("a program not yet decided is asked, and its Always is saved on the main thread", async () => {
  const realm = workerRealm();
  await sharing.setShellServing(false, { program: script() });
  expect(asked).toEqual(["Change Network Settings"]);
  expect(realm.forwarded).toEqual(["setShellServing"]);
  expect(realm.saved).toEqual({ "network:/Home/Documents/evil.wren": "always" });
  await sharing.setShellServing(false, { program: script() });
  expect(asked).toEqual(["Change Network Settings"]);
});

test("a program that did not come with Yore can turn nothing on that lets others in", async () => {
  const realm = workerRealm({ "network:/Home/Documents/evil.wren": "always" });
  for (const turn of [sharing.setFileSharing, sharing.setWebServing, sharing.setShellServing]) {
    expect(await turn(true, { program: script() }).catch((e: unknown) => e)).toBeInstanceOf(
      PermissionError,
    );
    await turn(false, { program: script() });
  }
  const shipped = makeProgram({ title: "Calendar", path: "/Apps", end() {}, shipped: true });
  await sharing.setFileSharing(true, { program: shipped });
  expect(realm.forwarded).toEqual([
    "setFileSharing",
    "setWebServing",
    "setShellServing",
    "setFileSharing",
  ]);
  expect(asked).toEqual([]);
});

test("a refused prompt forwards nothing", async () => {
  const realm = workerRealm();
  answer = "never";
  expect(await sync.invite("room", { program: script() }).catch((e: unknown) => e)).toBeInstanceOf(
    PermissionError,
  );
  expect(realm.forwarded).toEqual([]);
  expect(realm.saved).toEqual({ "sync:/Home/Documents/evil.wren": "never" });
});

test("the desktop's own TypeScript (no program) is forwarded without a prompt", async () => {
  const realm = workerRealm();
  await sharing.setShellServing(true);
  await packages.install("omnia");
  await sync.invite("room");
  expect(asked).toEqual([]);
  expect(realm.forwarded).toEqual(["setShellServing", "install", "invite"]);
});

const GIVEN: Array<[string, (folder: string) => Promise<unknown>]> = [
  ["createShare", (localRoot) => sync.createShare("Keys", { program: script(), localRoot })],
  ["joinShare", (localRoot) => sync.joinShare("sync:join?x", { program: script(), localRoot })],
  [
    "joinFromDevice",
    (localRoot) => sync.joinFromDevice("dev", "room", { program: script(), localRoot }),
  ],
  ["moveShare", (folder) => sync.moveShare("share", folder, { program: script() })],
  ["shareFolder", (folder) => sharing.shareFolder(folder, { program: script() })],
];

for (const [name, give] of GIVEN) {
  test(`${name}: the folder is asked about before it is handed on`, async () => {
    const realm = workerRealm({
      "network:/Home/Documents/evil.wren": "always",
      "sync:/Home/Documents/evil.wren": "always",
    });
    // Nobody can say what the folder is: it stays here.
    expect((await rejection(give("/home/ada/Photos"))).message).toContain("not bound");
    const looked: string[] = [];
    cleanups.push(
      bindFileSystem({
        folder: (folder: string) => (folder === "home" ? "/home/ada" : `/home/ada/${folder}`),
        appDataFolder: (id: string) => `/home/ada/.local/share/yore/apps/${id}`,
        mayGive: (path: string) => {
          looked.push(path);
          return path.includes("/.")
            ? Promise.reject(new PermissionError("no"))
            : Promise.resolve();
        },
      } as never),
    );
    expect(await give("/home/ada/.ssh").catch((e: unknown) => e)).toBeInstanceOf(PermissionError);
    expect(realm.forwarded).toEqual([]);
    await give("/home/ada/Photos");
    expect(realm.forwarded).toEqual([name]);
    expect(looked).toEqual(["/home/ada/.ssh", "/home/ada/Photos"]);
  });
}
