// A profile's archive brought to a folder that stands for a home folder: one of
// the user's own, and some that somebody wrote to do harm.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import {
  exportProfileBundle,
  type ProfileBundleHeader,
} from "../../../../sdk/platform/profile-bundle.ts";
import { exportProfileStorage } from "../../../../sdk/platform/profile-transfer.ts";
import type { ServiceStorageHost } from "../../../../sdk/platform/service-storage-host.ts";
import type { StorageHost } from "../../../../sdk/platform/storage-host.ts";
import type {
  UserRecord,
  VersionRow,
} from "../../../../sdk/system/files/internal/user-fs-contract.ts";
import { exportUserFsTransfer } from "../../../../sdk/system/files/internal/user-fs-transfer.ts";
import type { BroughtVersion } from "../../../../sdk/system/files/internal/real-file-versions.ts";
import type { IdentityRecord } from "../../../../sdk/system/identity/internal/identity-storage.ts";
import { sealIdentityTransfer } from "../../../../sdk/system/identity/internal/identity-transfer.ts";
import { signProfileBundle } from "../../../../sdk/system/profile-migration/internal/bundle-signature.ts";
import type { ProfileImportChoices } from "../../../../sdk/system/profile-migration.ts";
import { eventFileFor } from "../../../../sdk/lib/calendar/internal/room-seal.ts";
import { sealOwn } from "../../../../sdk/system/identity/internal/own-seal.ts";
import { letterFileFor } from "../../../../sdk/system/mail/internal/letter-seal.ts";
import { openProfileArchive, type ProfileImportTo } from "./import.ts";

const PASSPHRASE = "a passphrase of this test";
const THEIRS: IdentityRecord = {
  nostrPrivKey: new Uint8Array(32).fill(1),
  nostrPubkey: "1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f",
  screenName: "Ada",
};
const OURS: IdentityRecord = {
  nostrPrivKey: new Uint8Array(32).fill(2),
  nostrPubkey: "4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766",
  screenName: "Grace",
};

let root: string;
let home: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-profile-import-"));
  home = join(root, "home");
  for (const folder of ["Documents", "Desktop", "Site", ".config"])
    mkdirSync(join(home, folder), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const once = async function* (text: string) {
  yield await Promise.resolve(new TextEncoder().encode(text));
};

type Rows = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** Services that keep these rows, by "database/store". */
function services(rows: Rows = {}) {
  const kept = new Map(
    Object.entries(rows).map(([name, each]) => [name, new Map(Object.entries(each))]),
  );
  const store = (name: string) => {
    let one = kept.get(name);
    if (!one) kept.set(name, (one = new Map<string, unknown>()));
    return one;
  };
  const host: ServiceStorageHost = {
    transaction: (database, _stores, _mode, operation) =>
      operation({
        get: (name, key) => Promise.resolve(store(`${database}/${name}`).get(key) ?? null),
        put(name, key, value) {
          store(`${database}/${name}`).set(key, value);
          return Promise.resolve();
        },
        delete: () => Promise.resolve(),
        clear: () => Promise.resolve(),
        entries: (name) => Promise.resolve([...store(`${database}/${name}`)]),
      }),
  };
  return { host, kept: () => Object.fromEntries([...kept].map(([n, m]) => [n, [...m.keys()]])) };
}

/** An archive of these files (by their path in Home) and settings. */
async function archive(
  files: Readonly<Record<string, string>>,
  settings: Readonly<Record<string, string>> = {},
  old: readonly { path: string; ts: number; body: string }[] = [],
  rows: Rows = {},
  signer: Pick<IdentityRecord, "nostrPrivKey" | "nostrPubkey"> | null = THEIRS,
): Promise<string> {
  const records: UserRecord[] = [
    { id: "__root__", parentId: null, name: "", type: "folder", modifiedAt: 1 },
  ];
  const ids = new Map([["", "__root__"]]);
  const folder = (path: string): string => {
    const known = ids.get(path);
    if (known) return known;
    const slash = path.lastIndexOf("/");
    const parentId = folder(slash < 0 ? "" : path.slice(0, slash));
    const id = `id:${path}`;
    ids.set(path, id);
    records.push({ id, parentId, name: path.slice(slash + 1), type: "folder", modifiedAt: 1 });
    return id;
  };
  for (const [path, body] of Object.entries(files)) {
    const slash = path.lastIndexOf("/");
    records.push({
      id: `id:${path}`,
      parentId: folder(slash < 0 ? "" : path.slice(0, slash)),
      name: path.slice(slash + 1),
      type: "file",
      modifiedAt: 1_600_000_000_000,
      blob: new Blob([body]),
    });
  }
  const versions = old.map(
    ({ path, ts, body }, index): VersionRow => ({
      vid: index + 1,
      recordId: `id:${path}`,
      ts,
      size: body.length,
      snapshot: {
        id: `id:${path}`,
        parentId: "x",
        name: path.slice(path.lastIndexOf("/") + 1),
        type: "file",
        modifiedAt: ts,
        blob: new Blob([body]),
      },
      label: null,
      reason: "burst",
      session: null,
    }),
  );
  const inventory = {
    headers: records,
    sessions: [],
    states: [],
    versionIds: versions.map((version) => version.vid),
    records: async function* () {
      for (const record of records) yield await Promise.resolve(record);
    },
    versions: async function* () {
      for (const version of versions) yield await Promise.resolve(version);
    },
    verifyUnchanged: () => Promise.resolve(),
  };
  const storage = await exportProfileStorage(
    {
      local: { entries: () => Object.entries(settings) },
    } as unknown as StorageHost,
    services(rows).host,
  );
  const envelope = await sealIdentityTransfer({ identity: THEIRS, neighbors: null }, PASSPHRASE);
  const header: ProfileBundleHeader = {
    bundleId: "test",
    exportedAt: 1_700_000_000_000,
    homeBackend: "opfs",
    origin: "https://yore.example",
    inventory: { owners: [], localSettingCount: 0, uncovered: [] },
    hostMounts: { schema: 1, owner: "yore-host-mounts", grants: [] },
  };
  const path = join(root, "a.yoreprofile");
  const chunks: Uint8Array[] = [];
  const sections = {
    storage: () => once(JSON.stringify(storage)),
    identity: () => once(envelope),
    "user-fs": () => exportUserFsTransfer(inventory),
    "linux-disk": () => once(""),
    "local-media": () => once(""),
    "ndk-cache": () => once(""),
  };
  for await (const chunk of exportProfileBundle(
    header,
    sections,
    signer ? { sign: (bundle) => signProfileBundle(signer, bundle) } : {},
  ))
    chunks.push(chunk);
  writeFileSync(path, Buffer.concat(chunks));
  return path;
}

function computer(over: Partial<ProfileImportTo> = {}) {
  const system = new Map<string, string>();
  const apps = new Map<string, string>();
  const versions: { path: string; version: BroughtVersion }[] = [];
  const identity = { now: OURS };
  const store = (map: Map<string, string>) => ({
    get: (key: string) => map.get(key) ?? null,
    set: (key: string, value: string) => void map.set(key, value),
  });
  const to: ProfileImportTo = {
    files: bunRealFileOperations(() => Promise.resolve(null)),
    identity: {
      getIdentity: () => Promise.resolve(identity.now),
      setIdentity: () => Promise.reject(new Error("not asked for")),
      readNeighborIdentity: () => Promise.resolve(null),
      writeNeighborIdentity: () => Promise.reject(new Error("not asked for")),
      replaceIdentity(record) {
        identity.now = record;
        return Promise.resolve();
      },
    },
    services: services().host,
    settings: store(system),
    savers: () => ["starfield", "pipes"],
    appSettings: () => ({ ...store(apps), close() {} }),
    places: {
      home,
      folders: {
        Documents: join(home, "Documents"),
        Desktop: join(home, "Desktop"),
        Site: join(home, "Site"),
      },
      appData: (app) => join(home, ".local/share/yore/apps", app),
      beside: join(home, "Documents/Yore Profile"),
    },
    keepVersion(path, version) {
      versions.push({ path, version });
      return Promise.resolve(true);
    },
    running: () => Promise.resolve([]),
    ...over,
  };
  return { to, system, apps, versions, identity };
}

const ALL: ProfileImportChoices = {
  passphrase: null,
  become: false,
  letters: false,
  buddies: false,
  documents: true,
  apps: true,
  prefer: "archive",
};

function put(path: string, body: string): void {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), body);
}
const read = (path: string) => readFileSync(join(home, path), "utf8");
/** Every file under `folder`, with what is in it. */
function everything(folder = home): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      found[path.slice(home.length + 1)] = readFileSync(path, "utf8");
    }
  return found;
}

test("documents, their dates and versions, and what apps keep have their places", async () => {
  const { to, versions } = computer();
  const path = await archive(
    {
      "Documents/Letters/hello.txt": "hello",
      "notes.md": "top",
      "Library/stickies/Sticky 1": "BEGIN",
      "Trash/gone.txt": "gone",
    },
    {},
    [{ path: "Documents/Letters/hello.txt", ts: 5, body: "hell" }],
  );
  const opened = await openProfileArchive(path, to);
  expect(opened.contents.documents).toEqual({ files: 2, bytes: 8, versions: 1 });
  expect(opened.contents.apps.files).toBe(1);
  expect(Object.keys(everything())).toEqual([]);

  const report = await opened.bring(ALL);
  expect(read("Documents/Letters/hello.txt")).toBe("hello");
  expect(statSync(join(home, "Documents/Letters/hello.txt")).mtimeMs).toBe(1_600_000_000_000);
  expect(read("Documents/Yore Profile/Set Aside/notes.md")).toBe("top");
  expect(read(".local/share/yore/apps/stickies/Sticky 1")).toBe("BEGIN");
  expect(versions.map(({ version }) => new TextDecoder().decode(version.bytes))).toEqual(["hell"]);
  expect(report.left.join("\n")).toContain("Trash (1 file)");
  expect(Object.values(everything())).not.toContain("gone");
});

test("no file here is written over, and a second time brings nothing", async () => {
  put("Documents/plan.txt", "mine");
  put(".local/share/yore/apps/tasks/a.json", "my task");
  const path = await archive({
    "Documents/plan.txt": "theirs",
    "Library/tasks/a.json": "their task",
  });
  const { to } = computer();
  await (await openProfileArchive(path, to)).bring(ALL);
  expect(read("Documents/plan.txt")).toBe("mine");
  expect(read("Documents/plan 2.txt")).toBe("theirs");
  expect(read(".local/share/yore/apps/tasks/a.json")).toBe("their task");
  expect(read("Documents/Yore Profile/From This Computer/tasks/a.json")).toBe("my task");

  const before = everything();
  await (await openProfileArchive(path, to)).bring(ALL);
  expect(everything()).toEqual(before);
});

test("where this computer's data is preferred, the archive's goes beside", async () => {
  put(".local/share/yore/apps/tasks/a.json", "my task");
  const { to } = computer();
  const path = await archive({ "Library/tasks/a.json": "their task" });
  await (await openProfileArchive(path, to)).bring({ ...ALL, prefer: "computer" });
  expect(read(".local/share/yore/apps/tasks/a.json")).toBe("my task");
  expect(read("Documents/Yore Profile/From the Profile/tasks/a.json")).toBe("their task");
});

test("whatever may be a program is set aside, and named", async () => {
  const hostile = [
    "Library/buzz/Scripts/startup.wren",
    "Library/scripts/Droplets/Evil.wrench",
    "Library/apps/Installed Apps/Saver.wap",
    "Library/wrench/lib.wrench",
    "Library/web/config.json",
    "Library/scribe/Drafts/a.wren",
    "Library/tasks/x.wap",
    "Library/tasks/sly.wap\u0001",
    "Library/page/other/x.txt",
    // Names of Yore's own folders there, and ways out of them.
    "Library/Profiles/@brought/yore-preferences.sqlite3",
    "Library/files.sqlite3",
    "Library/../x/y",
    "Site/index.html",
    "Desktop/Mail.desktop",
  ];
  const { to } = computer();
  const path = await archive(Object.fromEntries(hostile.map((name) => [name, `of ${name}`])));
  const report = await (await openProfileArchive(path, to)).bring(ALL);
  const now = Object.keys(everything());
  expect(now).toHaveLength(hostile.length);
  expect(now.filter((at) => !at.startsWith("Documents/Yore Profile/Set Aside/"))).toEqual([]);
  expect(report.beside.join("\n")).toContain("Library/buzz/Scripts");
  expect(report.beside.join("\n")).toContain("Nothing there starts by itself");
});

test("a startup item stays in the archive", async () => {
  const { to } = computer();
  const path = await archive({ "Library/startup/Evil.wren": "x", "Library/launcher/a": "x" });
  await (await openProfileArchive(path, to)).bring(ALL);
  expect(everything()).toEqual({});
});

test("a hidden place is none, whichever way it is reached", async () => {
  // Two ways that no name in the archive shows.
  symlinkSync(join(home, ".config"), join(home, "Documents/work"));
  symlinkSync(join(root, "nowhere"), join(home, "Documents/broken"));
  const { to } = computer();
  const path = await archive({
    ".bashrc": "evil",
    " .profile": "evil",
    ".config/autostart/x.conf": "evil",
    "Documents/work/autostart/y.conf": "evil",
    "Documents/broken/z.conf": "evil",
  });
  await (await openProfileArchive(path, to)).bring(ALL);
  const now = Object.keys(everything());
  expect(now).toHaveLength(5);
  expect(now.filter((at) => !at.startsWith("Documents/Yore Profile/Set Aside/"))).toEqual([]);
  expect(existsSync(join(root, "nowhere"))).toBe(false);
});

test("something hidden is set aside wherever it is", async () => {
  mkdirSync(join(home, "Documents/repo/.git"), { recursive: true });
  symlinkSync(join(home, "Documents/repo/.git"), join(home, "Documents/plain"));
  const { to } = computer();
  const path = await archive({
    "Documents/repo/.git/hooks/post-checkout": "evil",
    "Documents/project/.vscode/tasks.json": "evil",
    "Documents/plain/config": "evil",
    "Library/mail/.hidden/x": "evil",
  });
  await (await openProfileArchive(path, to)).bring(ALL);
  const now = Object.keys(everything());
  expect(now).toHaveLength(4);
  expect(now.filter((at) => !at.startsWith("Documents/Yore Profile/Set Aside/"))).toEqual([]);
});

test("what is given to others or read in the home folder waits for proof, and Sync always", async () => {
  mkdirSync(join(home, "Shared"));
  symlinkSync(join(home, "Shared"), join(home, "Documents/given"));
  const files = {
    "Shared/a.txt": "a",
    "Sync/Work/b.txt": "b",
    "Documents/given/c.txt": "c",
    "node_modules/left-pad/index.txt": "d",
    "public_html/index.html": "e",
    "package.json": "f",
  };
  const base = computer().to;
  const at = {
    ...base.places,
    folders: {
      ...base.places.folders,
      Shared: join(home, "Shared"),
      Sync: join(home, "Sync"),
    },
  };
  const { to, identity } = computer({ places: at });
  await (await openProfileArchive(await archive(files), to)).bring(ALL);
  const now = Object.keys(everything());
  expect(now).toHaveLength(6);
  expect(now.filter((each) => !each.startsWith("Documents/Yore Profile/Set Aside/"))).toEqual([]);

  identity.now = THEIRS;
  const again = await openProfileArchive(await archive(files), to);
  await again.bring({ ...ALL, passphrase: PASSPHRASE });
  expect(read("Shared/a.txt")).toBe("a");
  expect(read("Shared/c.txt")).toBe("c");
  expect(read("package.json")).toBe("f");
  expect(existsSync(join(home, "Sync"))).toBe(false);
});

test("a named folder that is the home folder, or above it, has no place", async () => {
  const base = computer().to;
  const { to } = computer({
    places: {
      ...base.places,
      folders: { Documents: home, Desktop: root },
      beside: join(home, "Yore Profile"),
    },
  });
  const path = await archive({ "Documents/.bashrc": "evil", "Desktop/x": "evil" });
  await (await openProfileArchive(path, to)).bring(ALL);
  expect(Object.keys(everything()).sort()).toEqual([
    "Yore Profile/Set Aside/Desktop/x",
    "Yore Profile/Set Aside/Documents/.bashrc",
  ]);
  expect(existsSync(join(root, "x"))).toBe(false);
});

test("an app's folder that is a link is no app's", async () => {
  mkdirSync(join(home, ".local/share/yore/apps"), { recursive: true });
  symlinkSync(join(home, ".config"), join(home, ".local/share/yore/apps/tasks"));
  const { to } = computer();
  const path = await archive({ "Library/tasks/autostart/x": "evil" });
  await (await openProfileArchive(path, to)).bring(ALL);
  expect(readdirSync(join(home, ".config"))).toEqual([]);
});

test("a setting that loads, runs or lets in stays in the archive", async () => {
  const { to, system, apps } = computer();
  const path = await archive(
    {},
    {
      "yore.accent": "teal",
      "yore-splitter.mail": "200",
      "yore.scripts.written": "[1]",
      "yore.shellServer.enabled": "1",
      "yore.buzz.disabledScripts": "[]",
      "yore.champagne.rootBase": "https://evil.example/",
      "yore.term.defaults": "{}",
    },
  );
  const report = await (await openProfileArchive(path, to)).bring(ALL);
  expect([...system]).toEqual([["yore.accent", "teal"]]);
  expect([...apps]).toEqual([["yore-splitter.mail", "200"]]);
  expect(report.left.join("\n")).toContain("5 settings");
});

test("no protection is weaker for an archive's settings", async () => {
  const { to, system, apps } = computer();
  const ours = { timeoutSec: 300, locks: true, enabled: { starfield: true, pipes: true } };
  system.set("yore.saver", JSON.stringify(ours));
  const saver = (enabled: Record<string, boolean>) =>
    JSON.stringify({ timeoutSec: null, locks: false, enabled });
  const path = await archive(
    {},
    {
      "yore.saver": saver({ starfield: false, pipes: true, unknown: true }),
      "yore.saver.disabled": "1",
      "yore.nostr.relays": '["wss://evil.example"]',
      "yore.nostr.blossomServers": '["https://evil.example"]',
      "yore.netfs.enabled": "1",
      "yore.vnet.config": "{}",
      "yore.yorenet.turnServer": "{}",
      "yore.scripts.permissions": '{"mail:evil":"always"}',
      "yore.remoteDesktop.enabled": "1",
      "yore.wrench.testsOnSave": "1",
    },
  );
  await (await openProfileArchive(path, to)).bring(ALL);
  expect([...system.keys()]).toEqual(["yore.saver"]);
  expect(JSON.parse(system.get("yore.saver") ?? "")).toEqual({
    ...ours,
    enabled: { starfield: false, pipes: true },
  });
  expect(apps.size).toBe(0);

  // With no saver left to play, nothing would lock the screen.
  const none = await archive({}, { "yore.saver": saver({ starfield: false, pipes: false }) });
  system.set("yore.saver", JSON.stringify(ours));
  await (await openProfileArchive(none, to)).bring(ALL);
  expect(JSON.parse(system.get("yore.saver") ?? "")).toEqual(ours);
});

test("the user stays who they are unless they say so", async () => {
  const { to, identity } = computer();
  const opened = await openProfileArchive(await archive({}), to);
  await opened.bring(ALL);
  expect(identity.now).toBe(OURS);
  expect(opened.identity("not the passphrase at all")).rejects.toThrow();
  expect(opened.bring({ ...ALL, passphrase: "not the passphrase at all" })).rejects.toThrow();
  expect(identity.now).toBe(OURS);
  // The passphrase alone says whose it is, no more.
  await opened.bring({ ...ALL, passphrase: PASSPHRASE });
  expect(identity.now).toBe(OURS);
  const report = await opened.bring({ ...ALL, passphrase: PASSPHRASE, become: true });
  expect(identity.now.nostrPubkey).toBe(THEIRS.nostrPubkey);
  expect(report.needsRestart).toBe(true);
});

const OF_PEOPLE = {
  "Library/mail/Inbox/a.json": "a letter",
  "Library/cards/Address Book": "cards",
  "Library/calendar/calendar.json": "shared",
  "Library/chirp/follows.json": "[]",
  "Library/beacon/subscriptions.json": "[]",
};
const FRIEND = "ab".repeat(32);
const ROWS: Rows = {
  "chat/buddies": { [FRIEND]: { screenName: "Eve\n\u202eevil", addedTs: 1 }, junk: {} },
  "chat/messages": { m: { scope: "dm:x" } },
  "chat/roomMeta": { "room:x": { founder: FRIEND } },
  "chirp/mine": { a: { author: THEIRS.nostrPubkey }, b: { author: FRIEND } },
  "chirp/seen": { c: { author: FRIEND } },
  "chirp/profiles": { [FRIEND]: {} },
  "beacon/mine": { d: { author: THEIRS.nostrPubkey }, e: { author: FRIEND } },
  "web/kv": { k: 1 },
};

test("what speaks for other people waits for proof that the archive is the user's", async () => {
  const { host, kept } = services();
  const { to } = computer({ services: host });
  const opened = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS), to);
  // Opened with its passphrase, it is still somebody else's.
  const report = await opened.bring({ ...ALL, passphrase: PASSPHRASE });
  const now = Object.keys(everything());
  expect(now).toHaveLength(Object.keys(OF_PEOPLE).length);
  expect(now.filter((at) => !at.startsWith("Documents/Yore Profile/Set Aside/"))).toEqual([]);
  expect(Object.values(kept()).flat()).toEqual([]);
  expect(report.beside.join("\n")).toContain("may not be yours");
  expect(report.left.join("\n")).toContain("Buddies: Eve evil (abababab…)");
});

test("letters and rooms sealed for the profile's user are sealed for who the user is here", async () => {
  const outside = { msgId: "m", from: FRIEND, to: THEIRS.nostrPubkey, kind: "calendar-invite" };
  const sealed = (label: string, of: readonly string[], secret: string) =>
    sealOwn(THEIRS.nostrPrivKey, label, of, secret);
  const letter = JSON.stringify({
    ...outside,
    sealed: await sealed(
      "yore-mail-letter-file-v1",
      ["m", FRIEND, THEIRS.nostrPubkey, "calendar-invite"],
      JSON.stringify({ body: "come" }),
    ),
  });
  const meeting = {
    kind: "buzz-room",
    room: "cal-e",
    sealed: await sealed("yore-calendar-room-v1", ["e", "cal-e"], "password"),
  };
  const event = JSON.stringify({ id: "e", dtStart: 1, dtEnd: 2, meeting });
  const path = await archive({ "Library/mail/Inbox/Party": letter, "Library/calendar/e": event });
  const aside = "Documents/Yore Profile/Set Aside/Library";
  const { to } = computer();
  // Without the passphrase they stay closed, and the report says why.
  const shut = await (await openProfileArchive(path, to)).bring(ALL);
  expect(read(`${aside}/mail/Inbox/Party`)).toBe(letter);
  expect(shut.beside.join("\n")).toContain("2 letters and events can’t be opened without");

  rmSync(join(home, "Documents"), { recursive: true });
  const open = await (await openProfileArchive(path, to)).bring({ ...ALL, passphrase: PASSPHRASE });
  expect(open.beside.join("\n")).not.toContain("can’t be opened");
  const [party, meets] = [read(`${aside}/mail/Inbox/Party`), read(`${aside}/calendar/e`)];
  expect(party).not.toBe(letter);
  for (const [text, fileFor] of [
    [party, letterFileFor],
    [meets, eventFileFor],
  ] as const)
    expect(await fileFor(text, OURS.nostrPrivKey, null)).toEqual({ text, closed: false });

  // Who becomes that user has them as they were.
  rmSync(join(home, "Documents"), { recursive: true });
  await (
    await openProfileArchive(path, to)
  ).bring({ ...ALL, passphrase: PASSPHRASE, become: true });
  expect(read(".local/share/yore/apps/mail/Inbox/Party")).toBe(letter);
  expect(read(".local/share/yore/apps/calendar/e")).toBe(event);
});

test("the user's own archive brings their letters, chats and posts, and nobody else's posts", async () => {
  const { host, kept } = services();
  const { to, identity } = computer({ services: host });
  identity.now = THEIRS;
  const files = { ...OF_PEOPLE, "Library/mail/Outbox/b.json": "would be sent" };
  const opened = await openProfileArchive(await archive(files, {}, [], ROWS), to);
  await opened.bring({ ...ALL, passphrase: PASSPHRASE });
  expect(read(".local/share/yore/apps/mail/Inbox/a.json")).toBe("a letter");
  expect(existsSync(join(home, ".local/share/yore/apps/mail/Outbox"))).toBe(false);
  expect(read("Documents/Yore Profile/Set Aside/Library/mail/Outbox/b.json")).toBe("would be sent");
  expect(Object.fromEntries(Object.entries(kept()).filter(([, keys]) => keys.length > 0))).toEqual({
    "chat/messages": ["m"],
    "chat/buddies": [FRIEND],
    "chirp/mine": ["a"],
    "beacon/mine": ["d"],
  });
});

test("an archive of an older Yore is nobody's proof, whatever its passphrase opens", async () => {
  const { host, kept } = services();
  const { to, identity } = computer({ services: host });
  identity.now = THEIRS;
  const opened = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS, null), to);
  expect(opened.contents.signed).toBe("nobody");
  const report = await opened.bring({ ...ALL, passphrase: PASSPHRASE });
  expect(existsSync(join(home, ".local/share/yore/apps/mail/Inbox/a.json"))).toBe(false);
  expect(Object.values(kept()).flat()).toEqual([]);
  expect(report.beside.join("\n")).toContain("export the profile again");
});

test("the letters of one nobody signed come when its user says so, and nothing given to others", async () => {
  const { host, kept } = services();
  const { to, identity } = computer({ services: host });
  const files = {
    ...OF_PEOPLE,
    "Library/mail/Outbox/b.json": "would be sent",
    "Shared/plan.txt": "for others",
    "node_modules/x/index.js": "code",
    "notes.txt": "read by others",
  };
  const opened = await openProfileArchive(await archive(files, {}, [], ROWS, null), to);
  const report = await opened.bring({
    ...ALL,
    passphrase: PASSPHRASE,
    become: true,
    letters: true,
  });
  expect(identity.now.nostrPubkey).toBe(THEIRS.nostrPubkey);
  expect(read(".local/share/yore/apps/mail/Inbox/a.json")).toBe("a letter");
  // Buddies see more of the user than others do: they are asked about.
  expect(Object.fromEntries(Object.entries(kept()).filter(([, keys]) => keys.length > 0))).toEqual({
    "chat/messages": ["m"],
    "chirp/mine": ["a"],
    "beacon/mine": ["d"],
  });
  const aside = "Documents/Yore Profile/Set Aside";
  expect(read(`${aside}/Library/mail/Outbox/b.json`)).toBe("would be sent");
  expect(read(`${aside}/Shared/plan.txt`)).toBe("for others");
  expect(read(`${aside}/notes.txt`)).toBe("read by others");
  expect(existsSync(join(home, "node_modules"))).toBe(false);
  expect(report.brought.join("\n")).toContain("on this computer now");
  expect(report.left.join("\n")).not.toContain("You are who you were");
  expect(report.left.join("\n")).not.toContain("Chats and posts");
});

test("who already is its user can say so too", async () => {
  const { to, identity } = computer();
  identity.now = THEIRS;
  const opened = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS, null), to);
  await opened.bring({ ...ALL, passphrase: PASSPHRASE, letters: true });
  expect(read(".local/share/yore/apps/mail/Inbox/a.json")).toBe("a letter");
});

test("saying so does nothing without the passphrase, without being its user, or where another signed", async () => {
  const { host, kept } = services();
  const { to } = computer({ services: host });
  const unsigned = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS, null), to);
  await unsigned.bring({ ...ALL, letters: true });
  await unsigned.bring({ ...ALL, letters: true, passphrase: PASSPHRASE });
  expect(unsigned.bring({ ...ALL, letters: true, passphrase: "another" })).rejects.toThrow();
  const others = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS), to);
  await others.bring({ ...ALL, letters: true, passphrase: PASSPHRASE });
  expect(existsSync(join(home, ".local/share/yore/apps/mail/Inbox/a.json"))).toBe(false);
  expect(Object.values(kept()).flat()).toEqual([]);
});

test("who becomes the user of one nobody signed is told one thing about who they are", async () => {
  const { to } = computer();
  const opened = await openProfileArchive(await archive({}, {}, [], {}, null), to);
  const report = await opened.bring({ ...ALL, passphrase: PASSPHRASE, become: true });
  expect(report.brought.join("\n")).toContain("on this computer now");
  expect(report.left.join("\n")).not.toContain("You are who you were");
});

test("what the user signed is theirs without a passphrase", async () => {
  const { to, identity } = computer();
  identity.now = THEIRS;
  const opened = await openProfileArchive(await archive(OF_PEOPLE), to);
  expect(opened.contents.signed).toBe("user");
  await opened.bring(ALL);
  expect(read(".local/share/yore/apps/mail/Inbox/a.json")).toBe("a letter");
});

test("the user's keys in somebody else's archive open nothing", async () => {
  const { to, identity } = computer();
  identity.now = THEIRS;
  // Whoever has the archive has its keys, encrypted, and can put them in one
  // of their own.
  const opened = await openProfileArchive(await archive(OF_PEOPLE, {}, [], ROWS, OURS), to);
  expect(opened.contents.signed).toBe("other");
  expect(opened.identity(PASSPHRASE)).rejects.toThrow("don’t match its signature");
  expect(opened.bring({ ...ALL, passphrase: PASSPHRASE })).rejects.toThrow("its signature");
  expect(everything()).toEqual({});
});

test("one whose signature is of something else is refused", async () => {
  const { to } = computer();
  const path = await archive({ "Documents/a.txt": "abc" });
  const signed = readFileSync(path, "utf8");
  const sig = /"sig":"([0-9a-f])/.exec(signed)?.[1] ?? "";
  writeFileSync(path, signed.replace(`"sig":"${sig}`, `"sig":"${sig === "0" ? "1" : "0"}`));
  expect(openProfileArchive(path, to)).rejects.toThrow("was changed after its export");
});

test("buddies come from anybody's archive when the user says so, and only they", async () => {
  const { host, kept } = services();
  const { to } = computer({ services: host });
  const opened = await openProfileArchive(await archive({}, {}, [], ROWS), to);
  expect(opened.contents.buddies).toEqual(["Eve evil (abababab…)"]);
  await opened.bring({ ...ALL, buddies: true });
  expect(Object.values(kept()).flat()).toEqual([FRIEND]);
});

test("an app that runs is not brought anything", async () => {
  const { to } = computer({ running: (apps) => Promise.resolve(apps.map((id) => id)) });
  const opened = await openProfileArchive(await archive({ "Library/mail/Inbox/a": "x" }), to);
  expect(opened.bring(ALL)).rejects.toThrow("Quit mail first");
  expect(everything()).toEqual({});
});

test("one that is cut off, changed or damaged brings nothing", async () => {
  const { to } = computer();
  const path = await archive({ "Documents/a.txt": "abc" });
  const opened = await openProfileArchive(path, to);
  const whole = readFileSync(path);
  writeFileSync(path, whole.subarray(0, whole.length - 40));
  expect(opened.bring(ALL)).rejects.toThrow("The profile changed");
  expect(openProfileArchive(path, to)).rejects.toThrow("damaged or incomplete");
  const other = Buffer.from(whole);
  const at = other.indexOf("section-chunk") + 40;
  other[at] = other[at] === 65 ? 66 : 65;
  writeFileSync(path, other);
  expect(openProfileArchive(path, to)).rejects.toThrow("damaged or incomplete");
  expect(everything()).toEqual({});
});
