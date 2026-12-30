import { fixturePromise } from "../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../sdk/std/testing/required.ts";
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bindStorageHost, type KeyValueStorage } from "../sdk/platform/storage-host.ts";
import { createNativeVfs } from "../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { list, remove } from "../sdk/system/files.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { desktopEntryText, desktopLinkText } from "../sdk/platform/native/linux/desktop-entry.ts";
import { launcherAt } from "./platforms/linux-desktop/programs.ts";
import { bindIdentityPersistence } from "../sdk/system/identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../sdk/system/identity/internal/identity-storage.ts";
import {
  getIdentity,
  getSharedPaths,
  removeSharedPath,
  type NetFsIdentity,
} from "../sdk/system/neighbors/identity.ts";
import { bunRealFileOperations } from "../sdk/platform/native/real-files.ts";
import { createWorkContext } from "../sdk/platform/native/work-context.ts";
import { bindCallingContext } from "../sdk/system/program/internal/calling.ts";
import { createRealFileSystem } from "../sdk/system/files/internal/real-file-system.ts";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { testHostPlatform } from "./test-host-platform.ts";
import { APP_TABLE } from "./app-table.ts";
import { seedSystemDefaults } from "./system-defaults.ts";
import { registerPageVmFactory, renderPage } from "../sdk/system/web/render.ts";
import { createVM } from "../sdk/wren/index.ts";

registerPageVmFactory(createVM);
// Seeding a home is the desktop's own work.
afterAll(bindCallingContext(createWorkContext()));

function store(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    delete: (key) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
  };
}

test("original default manifests use host assets, retry failed reads and preserve existing user records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-defaults-assets-"));
  const local = store();
  const releaseStorage = bindStorageHost({
    local,
    session: store(),
    onLocalChange: () => () => {},
  });
  let identity: IdentityRecord | null = null;
  let neighbor: NetFsIdentity | null = null;
  const releaseIdentity = bindIdentityPersistence({
    getIdentity: () => fixturePromise(() => identity),
    setIdentity: (record) => {
      return fixturePromise(() => {
        identity = record;
      });
    },
    readNeighborIdentity: () => fixturePromise(() => neighbor),
    writeNeighborIdentity: (record) => {
      return fixturePromise(() => {
        neighbor = record;
      });
    },
  });
  const instance = createNativeVfs({ rootDirectory: directory, catalog: APP_TABLE });
  await instance.init();
  const vfs = applicationVfs(instance);
  const releaseFiles = bindFileSystem({ ...vfs, invalidate: instance.invalidate });
  const host = recordingEnvironment();
  const owner = await createDesktopRuntime({
    environment: host.environment,
    vfs,
    onSuspend: () => () => {},
    platform: testHostPlatform().platform,
  });
  const reads: string[] = [];
  let failDocuments = true;
  const assets = {
    read: async (path: string) => {
      reads.push(path);
      if (path === "documents/manifest.json" && failDocuments)
        throw new Error("Asset temporarily unavailable");
      return new Uint8Array(await readFile(resolve(import.meta.dir, "..", path)));
    },
  };
  try {
    await seedSystemDefaults(assets);
    expect((await vfs.stat("/Home/Library/startup/Buzz"))?.target).toBe("buzz:");
    expect(await vfs.stat("/Home/Desktop/Buzz")).toBeNull();
    expect(reads.filter((path) => !path.startsWith("apps/wrench/samples/"))).toEqual([
      "music/manifest.json",
      "documents/manifest.json",
      "roms/manifest.json",
    ]);
    expect(await vfs.stat("/Home/Desktop/Wrench Examples")).toBeNull();
    expect((await vfs.stat("/Home/Desktop/Wrench"))?.target).toBe("/Apps/Studio/Wrench.app");
    const welcome = await vfs.stat("/Home/Desktop/Welcome to YoreNet");
    expect(welcome?.target).toBe("/System/Web/Welcome to YoreNet.html");
    const welcomePage = await vfs.stat(
      requiredFixtureValue(
        requiredFixtureValue(
          welcome,
          "original default manifests use host assets, retry failed reads and preserve existing user records requires welcome",
        ).target,
        "original default manifests use host assets, retry failed reads and preserve existing user records requires welcome!.target",
      ),
    );
    expect(welcomePage?.type).toBe("webpage");
    expect(welcomePage?.writable).toBe(false);
    expect(
      await readFile(
        resolve(
          import.meta.dir,
          "..",
          requiredFixtureValue(
            requiredFixtureValue(
              welcomePage,
              "original default manifests use host assets, retry failed reads and preserve existing user records requires welcomePage",
            ).file,
            "original default manifests use host assets, retry failed reads and preserve existing user records requires welcomePage!.file",
          ),
        ),
        "utf8",
      ),
    ).toContain("Welcome to YoreNet");
    expect(await vfs.stat("/Home/Library/wrench/Libraries/Card Table.wrench")).not.toBeNull();
    const calcPin = "/Home/Library/launcher/Calc";
    expect((await vfs.stat(calcPin))?.target).toBe("/Apps/Accessories/Calc.wap");
    await vfs.patch(calcPin, { target: "/Apps/Accessories/Calc.app", ordinal: 350 });
    expect(local.get("yore.documents-seed-version")).toBeNull();
    for (const path of ["/Home/Music", "/Home/Games"])
      expect((await vfs.list(path)).length).toBeGreaterThan(0);
    const first = (await vfs.list("/Home/Music"))[0];
    await vfs.patch(
      requiredFixtureValue(
        first.path,
        "original default manifests use host assets, retry failed reads and preserve existing user records requires first.path",
      ),
      { title: "User title" },
    );
    failDocuments = false;
    reads.length = 0;
    await seedSystemDefaults(assets);
    expect(reads).toEqual(["documents/manifest.json"]);
    expect((await vfs.stat(calcPin))?.target).toBe("/Apps/Accessories/Calc.wap");
    expect((await vfs.stat(calcPin))?.ordinal).toBe(350);
    await vfs.patch(calcPin, { target: "/Apps/Accessories/Calc.wrap" });
    await seedSystemDefaults(assets);
    expect((await vfs.stat(calcPin))?.target).toBe("/Apps/Accessories/Calc.wap");
    expect((await vfs.list("/Home/Documents")).length).toBeGreaterThan(0);
    expect(local.get("yore.documents-seed-version")).toBe("3");
    expect((await vfs.stat("/Home/Documents/Teapot.obj"))?.mime).toBe("model/obj");
    expect(
      (
        await vfs.stat(
          requiredFixtureValue(
            first.path,
            "original default manifests use host assets, retry failed reads and preserve existing user records requires first.path",
          ),
        )
      )?.title,
    ).toBe("User title");

    // A prior backfill version gains Wrench without restoring an older icon
    // the user removed; removing Wrench afterward also stays a user choice.
    await vfs.remove("/Home/Desktop/Home");
    await vfs.remove("/Home/Desktop/Wrench");
    local.set("yore.desktop-aliases-backfill-version", "1");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Desktop/Home")).toBeNull();
    expect((await vfs.stat("/Home/Desktop/Wrench"))?.target).toBe("/Apps/Studio/Wrench.app");
    await vfs.remove("/Home/Desktop/Wrench");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Desktop/Wrench")).toBeNull();

    // An established desktop gains Welcome to YoreNet once; deleting it sticks.
    await vfs.remove("/Home/Desktop/Welcome to YoreNet");
    local.set("yore.desktop-aliases-backfill-version", "2");
    await seedSystemDefaults(assets);
    expect((await vfs.stat("/Home/Desktop/Welcome to YoreNet"))?.ordinal).toBe(2);
    await vfs.remove("/Home/Desktop/Welcome to YoreNet");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Desktop/Welcome to YoreNet")).toBeNull();

    // Upgrade an existing profile without resetting its customized folders.
    local.delete("yore.buzz-startup-migration-version");
    await vfs.remove("/Home/Library/startup/Buzz");
    await vfs.remove("/Home/Library/startup/Tips");
    await vfs.mkAlias("/Home/Desktop/Buzz", "/Apps/Internet/Buzz.app");
    await vfs.write("/Home/Desktop/Keep me", { type: "note", body: "My desktop" });
    await vfs.write("/Home/Library/startup/Custom", { type: "shortcut", target: "calc:" });
    await seedSystemDefaults(assets);
    expect((await vfs.stat("/Home/Library/startup/Buzz"))?.target).toBe("buzz:");
    expect(await vfs.stat("/Home/Desktop/Buzz")).toBeNull();
    expect(await vfs.stat("/Home/Library/startup/Tips")).toBeNull();
    expect(await vfs.stat("/Home/Desktop/Keep me")).not.toBeNull();
    expect((await vfs.stat("/Home/Library/startup/Custom"))?.target).toBe("calc:");

    // After migration, a user's choice to remove startup or restore the alias persists.
    await vfs.remove("/Home/Library/startup/Buzz");
    await vfs.mkAlias("/Home/Desktop/Buzz", "/Apps/Internet/Buzz.app");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Library/startup/Buzz")).toBeNull();
    expect((await vfs.stat("/Home/Desktop/Buzz"))?.target).toBe("/Apps/Internet/Buzz.app");

    // Existing starter pages gain request identity without losing authored text.
    for (const path of ["/Home/Site/index.md", "/Home/Library/web/Public/index.md"]) {
      const current = (await vfs.stat(path))?.body as string;
      const legacy = current
        .replace(
          /if \(Req.signed[\s\S]*?\n\}/,
          'if (entry != null && entry != "") {\n  book = book + "- " + entry + "\\\\n"\n  Store.set("guestbook", book)\n}',
        )
        .replace(
          "Leave a note — your screen name and signature are saved here for everyone to verify.",
          "Leave a note — it's saved right here on this machine, and everyone who visits sees it.",
        );
      await vfs.patch(path, { body: legacy + "\nCustom footer" });
    }
    local.set("yore.site-seed-version", "3");
    await seedSystemDefaults(assets);
    for (const path of ["/Home/Site/index.md", "/Home/Library/web/Public/index.md"]) {
      const migrated = (await vfs.stat(path))?.body as string;
      expect(migrated).toContain("Req.signed");
      expect(migrated).toContain("Req.screenName");
      expect(migrated).toContain("Custom footer");
      expect(migrated).not.toContain('if (entry != null && entry != "")');
    }
    const page = (await vfs.stat("/Home/Site/index.md"))?.body as string;
    const key = "a".repeat(64);
    const signature = "b".repeat(128);
    const saved = `- **Alice**: Hello  \n  Signed by \`${key}\` at \`2026-10-11T12:00:00Z\` · \`${signature}\`\n`;
    const storeOverlay = new Map<string, unknown>([["guestbook", saved]]);
    const rendered = await renderPage(page, { storeOverlay, preview: true });
    expect(rendered).toContain('aria-label="Signature recorded; proof unavailable"');
    expect(rendered).toContain("✍</span>");
    expect(rendered).toContain(`data-key="${key}" data-signature="${signature}"`);
    expect(rendered).toContain(".guestbook-proof:is(:hover, :focus-visible)::after");
    expect(rendered).not.toContain("Signed by `");
    expect(storeOverlay.get("guestbook")).toBe(saved);
    storeOverlay.set(`proof-${signature}`, "stored-proof");
    const inspectable = await renderPage(page, { storeOverlay, preview: true });
    expect(inspectable).toContain('aria-label="View signature"');
    expect(inspectable).toContain(`href="/.yore/proof/${signature}"`);
    expect(inspectable).toContain("✍</a>");
    storeOverlay.delete(`proof-${signature}`);

    // A profile that already had signed entries gains the hover view on upgrade.
    const oldSignedPage = page
      .replace(/\/\/ Keep the saved proof intact[\s\S]*?\n\}\n/, "")
      .replace(/\.guestbook-proof[^\n]*\n/g, "")
      .replace(" Hover over “Signed” to see the key.", "");
    await vfs.patch("/Home/Site/index.md", { body: oldSignedPage });
    local.set("yore.site-seed-version", "4");
    await seedSystemDefaults(assets);
    const upgradedSignedPage = (await vfs.stat("/Home/Site/index.md"))?.body as string;
    const upgradedRender = await renderPage(upgradedSignedPage, { storeOverlay, preview: true });
    expect(upgradedRender).toContain(`data-key="${key}" data-signature="${signature}"`);
    expect(upgradedSignedPage).toContain(".guestbook-proof:is(:hover, :focus-visible)::after");

    // Historic flags may describe the other backend. Missing desktop flags
    // and stale launcher/startup flags must never wipe a user's layout.
    const sample = "/Home/Documents/Teapot.obj";
    await vfs.remove(sample);
    await vfs.remove("/Home/Desktop/Wrench");
    await vfs.write("/Home/Library/launcher/Custom", { type: "shortcut", target: "calc:" });
    await vfs.write("/Home/Documents/Keep.page", { type: "page", body: "My document" });
    local.delete("yore.type-migration-version");
    local.delete("yore.desktop-seed-version");
    local.delete("yore.desktop-aliases-backfill-version");
    local.set("yore.quicklaunch-seed-version", "9");
    local.set("yore.startup-seed-version", "2");
    local.delete("yore.documents-seed-version");
    await seedSystemDefaults(assets, "existing-tree");
    expect(await vfs.stat("/Home/Desktop/Keep me")).not.toBeNull();
    expect((await vfs.stat("/Home/Documents/Keep.page"))?.type).toBe("page");
    expect(await vfs.stat("/Home/Desktop/Wrench")).toBeNull();
    expect(await vfs.stat("/Home/Library/launcher/Custom")).not.toBeNull();
    expect(await vfs.stat("/Home/Library/startup/Custom")).not.toBeNull();
    expect(await vfs.stat(sample)).toBeNull();
    local.delete("yore.documents-seed-version");
    await seedSystemDefaults(assets, "existing-tree");
    expect(await vfs.stat(sample)).toBeNull();
    // The first fallback boot can seed its own Shared folder. It must
    // preserve the signing/neighbor identity and saved sharing choices.
    const pubkey = (await getIdentity()).pubkey;
    for (const path of await getSharedPaths()) await removeSharedPath(path);
    local.delete("yore.shared-seed-version");
    await seedSystemDefaults(assets, "legacy");
    expect((await getIdentity()).pubkey).toBe(pubkey);
    expect(await getSharedPaths()).toEqual([]);
    expect(await vfs.stat(sample)).not.toBeNull();
    // Nor does another version of what is seeded share it again.
    local.set("yore.shared-seed-version", "9");
    await seedSystemDefaults(assets);
    expect(local.get("yore.shared-seed-version")).toBe("1");
    expect(await getSharedPaths()).toEqual([]);

    // A new tree in the same profile seeds independently of all prior flags.
    const newHome = createNativeVfs({
      rootDirectory: await mkdtemp(join(directory, "second-home-")),
      catalog: APP_TABLE,
    });
    await newHome.init();
    const newVfs = applicationVfs(newHome);
    releaseFiles();
    const releaseNewHome = bindFileSystem({ ...newVfs, invalidate: newHome.invalidate });
    try {
      expect(await newVfs.stat(sample)).toBeNull();
      await seedSystemDefaults(assets, "new-tree");
      expect(await newVfs.stat(sample)).not.toBeNull();
      expect(await newVfs.stat("/Home/Desktop/Wrench")).not.toBeNull();
      await newVfs.remove(sample);
      await seedSystemDefaults(assets, "new-tree");
      expect(await newVfs.stat(sample)).toBeNull();
    } finally {
      releaseNewHome();
      await newHome.dispose();
    }
  } finally {
    await owner.dispose();
    host.environment.dispose();
    releaseFiles();
    await instance.dispose();
    releaseIdentity();
    releaseStorage();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a home that is the user's own is added to once, and nothing in it replaced", async () => {
  const home = await mkdtemp(join(tmpdir(), "yore-kept-home-"));
  const releaseStorage = bindStorageHost({
    local: store(),
    session: store(),
    onLocalChange: () => () => {},
  });
  const releaseFiles = bindFileSystem(
    createRealFileSystem({
      ops: { ...bunRealFileOperations(), homeDirectory: () => home },
      appDataRoot: join(home, ".data"),
      closed: { yore: [] },
      folders: {
        games: join(home, "Games"),
        shared: join(home, "Public"),
        site: join(home, "Site"),
        // Turned off in user-dirs.dirs.
        documents: home,
      },
      launcher: (path) => launcherAt(path, [join(home, ".share")]),
      shortcut: (name, url) => ({
        name: `${name}.desktop`,
        text: desktopLinkText({ name, url }),
      }),
    }),
  );
  let room = false;
  const assets = {
    read: async (path: string) => {
      if (path === "music/numb.mid" && !room) throw new Error("No space left on device");
      return new Uint8Array(await readFile(resolve(import.meta.dir, "..", path)));
    },
  };
  const at = (...path: string[]) => join(home, ...path);
  try {
    const amp = at(".share/applications/computer.yore.amp.desktop");
    const appFile = (id: string) => (id === "amp" ? amp : null);
    await mkdir(at(".share/applications"), { recursive: true });
    await writeFile(amp, desktopEntryText({ name: "Amp", exec: ["yore-amp"] }));
    await mkdir(at("Music"));
    await mkdir(at("Desktop"));
    await writeFile(at("Desktop/mine.txt"), "mine");
    await writeFile(at("Music/Sandstorm.mid"), "mine");
    await seedSystemDefaults(assets, "kept", appFile);
    expect(await readFile(at("Desktop/mine.txt"), "utf8")).toBe("mine");
    expect(await readFile(at("Music/Sandstorm.mid"), "utf8")).toBe("mine");
    expect(await readFile(at("Music/Barbie Girl.mid"))).toEqual(
      await readFile(resolve(import.meta.dir, "../music/barbie-girl.mid")),
    );
    expect(await readdir(at("Games"))).toContain("Bottled.gen");
    expect((await readdir(at("Desktop"))).sort()).toEqual([
      "Amp",
      "GitHub.desktop",
      "Home",
      "codebutler.com.desktop",
      "mine.txt",
    ]);
    expect(await readlink(at("Desktop/Home"))).toBe(home);
    expect(await readlink(at("Desktop/Amp"))).toBe(amp);
    const entries = await list(at("Desktop"));
    const shown = (name: string) => entries.find((each) => each.name === name);
    expect(shown("Amp")).toMatchObject({
      type: "app",
      appId: "amp",
      label: "Amp",
      linkTarget: amp,
    });
    expect(shown("Home")).toMatchObject({ type: "folder", icon: { base: "px-home" }, ordinal: 0 });
    expect(shown("GitHub.desktop")).toMatchObject({
      type: "shortcut",
      label: "GitHub",
      target: "https://github.com/codebutler/yore",
    });
    expect(await readdir(home)).not.toContain("Teapot.obj");
    expect(await readdir(at("Music"))).not.toContain("Numb.mid");

    // One that did not fit comes when there is room; then a home is its user's.
    room = true;
    await seedSystemDefaults(assets, "kept", appFile);
    expect(await readdir(at("Music"))).toContain("Numb.mid");
    await rm(at("Music/Barbie Girl.mid"));
    // Deleting the link to a home leaves the home.
    await remove(at("Desktop/Home"));
    expect(await readdir(home)).toContain("Music");
    await seedSystemDefaults(assets, "kept", appFile);
    expect(await readdir(at("Music"))).not.toContain("Barbie Girl.mid");
    expect(await readdir(at("Desktop"))).not.toContain("Home");
  } finally {
    releaseFiles();
    releaseStorage();
    await rm(home, { recursive: true, force: true });
  }
});
