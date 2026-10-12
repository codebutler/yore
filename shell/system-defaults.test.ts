import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bindStorageHost, type KeyValueStorage } from "../sdk/platform/storage-host.ts";
import { createNativeVfs } from "../sdk/system/files/internal/native-vfs.ts";
import { applicationVfs } from "../sdk/system/files/internal/vfs-instance.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { bindIdentityPersistence } from "../sdk/system/identity/internal/identity-persistence.ts";
import type { IdentityRecord } from "../sdk/system/identity/internal/identity-storage.ts";
import type { NetFsIdentity } from "../sdk/system/neighbors/identity.ts";
import { recordingEnvironment } from "../sdk/gui/test-environment.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { testHostPlatform } from "./test-host-platform.ts";
import { APP_TABLE } from "./app-table.ts";
import { seedSystemDefaults } from "./system-defaults.ts";
import { SAMPLES } from "../apps/wrench/sample-catalog.ts";
import { EXAMPLES_FOLDER, examplePath } from "../apps/wrench/sample-files.ts";
import {
  parseProject,
  projectResource,
  serializeProject,
} from "../sdk/wren/runtime/project-model.ts";
import { renderPage } from "../sdk/system/web/render.ts";

function store(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}

test("original default manifests use host assets, retry failed reads and preserve existing user records", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-defaults-assets-"));
  const local = store();
  const releaseStorage = bindStorageHost({
    local,
    session: store(),
    onLocalChange: () => () => {},
    resetDatabases: async () => {},
  });
  let identity: IdentityRecord | null = null;
  let neighbor: NetFsIdentity | null = null;
  const releaseIdentity = bindIdentityPersistence({
    getIdentity: async () => identity,
    setIdentity: async (record) => {
      identity = record;
    },
    readNeighborIdentity: async () => neighbor,
    writeNeighborIdentity: async (record) => {
      neighbor = record;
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
    expect((await vfs.stat("/Home/Library/Startup/Buzz"))?.target).toBe("buzz:");
    expect(await vfs.stat("/Home/Desktop/Buzz")).toBeNull();
    expect(reads.filter((path) => !path.startsWith("apps/wrench/samples/"))).toEqual([
      "music/manifest.json",
      "documents/manifest.json",
      "roms/manifest.json",
    ]);
    expect((await vfs.stat("/Home/Desktop/Wrench Examples"))?.target).toBe(
      "/Home/Documents/Wrench/Examples",
    );
    expect((await vfs.list(EXAMPLES_FOLDER)).map((entry) => entry.name).sort()).toEqual([
      "Apps",
      "Games",
      "Libraries",
    ]);
    for (const sample of SAMPLES) expect(await vfs.stat(examplePath(sample))).not.toBeNull();
    expect(local.getItem("yore.documents-seed-version")).toBeNull();
    for (const path of ["/Home/Music", "/Home/Games"])
      expect((await vfs.list(path)).length).toBeGreaterThan(0);
    const first = (await vfs.list("/Home/Music"))[0]!;
    await vfs.patch(first.path!, { title: "User title" });
    failDocuments = false;
    reads.length = 0;
    await seedSystemDefaults(assets);
    expect(reads).toEqual(["documents/manifest.json"]);
    expect((await vfs.list("/Home/Documents")).length).toBeGreaterThan(0);
    expect(local.getItem("yore.documents-seed-version")).toBe("2");
    expect((await vfs.stat(first.path!))?.title).toBe("User title");

    // Version 2 used four folders. Merge Code-Only Apps into Apps and give
    // the other folders their shorter names without rewriting project files.
    const code = SAMPLES.find((sample) => sample.file === "tasks-code.wrench")!;
    const library = SAMPLES.find((sample) => sample.file === "contacts-library.wrench")!;
    const address = SAMPLES.find((sample) => sample.file === "address-book.wrench")!;
    const oldCode = `${EXAMPLES_FOLDER}/Code-Only Apps/${code.title}.wrench`;
    const oldLibrary = `${EXAMPLES_FOLDER}/Shared Libraries/${library.title}.wrench`;
    const oldAddress = `${EXAMPLES_FOLDER}/Example Apps/${address.title}.wrench`;
    await vfs.mkdir(`${EXAMPLES_FOLDER}/Code-Only Apps`);
    await vfs.mkdir(`${EXAMPLES_FOLDER}/Shared Libraries`);
    await vfs.mkdir(`${EXAMPLES_FOLDER}/Example Apps`);
    await vfs.move(examplePath(code), oldCode);
    await vfs.move(examplePath(library), oldLibrary);
    await vfs.move(examplePath(address), oldAddress);
    await vfs.patch(oldCode, { body: "edited code project" });
    const oldCodeId = (await vfs.stat(oldCode))?.id;
    local.setItem("yore.wrench.examples-seed-version", "2");
    await seedSystemDefaults(assets);
    expect((await vfs.stat(examplePath(code)))?.body).toBe("edited code project");
    expect((await vfs.stat(examplePath(code)))?.id).toBe(oldCodeId);
    expect(await vfs.stat(examplePath(library))).not.toBeNull();
    expect(await vfs.stat(examplePath(address))).not.toBeNull();
    expect(await vfs.stat(`${EXAMPLES_FOLDER}/Example Apps`)).toBeNull();
    expect(await vfs.stat(`${EXAMPLES_FOLDER}/Code-Only Apps`)).toBeNull();
    expect(await vfs.stat(`${EXAMPLES_FOLDER}/Shared Libraries`)).toBeNull();

    // Upgrade old flat filenames by moving their records, keeping edits and
    // respecting files a user removed from the earlier seed.
    const hello = SAMPLES.find((sample) => sample.file === "hello.wrench")!;
    const bill = SAMPLES.find((sample) => sample.file === "bill-splitter.wrench")!;
    const oldHello = `${EXAMPLES_FOLDER}/${hello.file}`;
    await vfs.move(examplePath(hello), oldHello);
    await vfs.patch(oldHello, { body: "user-edited project" });
    const oldHelloId = (await vfs.stat(oldHello))?.id;
    await vfs.remove(examplePath(bill));
    local.setItem("yore.wrench.examples-seed-version", "1");
    await seedSystemDefaults(assets);
    expect((await vfs.stat(examplePath(hello)))?.body).toBe("user-edited project");
    expect((await vfs.stat(examplePath(hello)))?.id).toBe(oldHelloId);
    expect(await vfs.stat(oldHello)).toBeNull();
    expect(await vfs.stat(examplePath(bill))).toBeNull();
    expect(local.getItem("yore.wrench.examples-seed-version")).toBe("8");

    // Existing game examples gain their embedded Help without losing edits.
    const tetris = SAMPLES.find((sample) => sample.file === "tetris.wrench")!;
    const tetrisPath = examplePath(tetris);
    const oldTetris = parseProject((await vfs.stat(tetrisPath))!.body as string);
    await vfs.patch(tetrisPath, {
      body: serializeProject({
        ...oldTetris,
        project: { ...oldTetris.project, description: "My edited Tetris" },
        resources: oldTetris.resources?.filter((resource) => resource.name !== "Help.md"),
      }),
    });
    local.setItem("yore.wrench.examples-seed-version", "6");
    await seedSystemDefaults(assets);
    const updatedTetris = parseProject((await vfs.stat(tetrisPath))!.body as string);
    expect(updatedTetris.project.description).toBe("My edited Tetris");
    expect(new TextDecoder().decode(projectResource(updatedTetris, "Help.md")!)).toStartWith(
      "# Tetris",
    );
    await vfs.patch(tetrisPath, {
      body: serializeProject({
        ...updatedTetris,
        resources: updatedTetris.resources?.map((resource) =>
          resource.name === "Help.md" ? { name: "Help.md", text: "# My Tetris guide\n" } : resource,
        ),
      }),
    });
    local.setItem("yore.wrench.examples-seed-version", "6");
    await seedSystemDefaults(assets);
    expect(
      new TextDecoder().decode(
        projectResource(parseProject((await vfs.stat(tetrisPath))!.body as string), "Help.md")!,
      ),
    ).toBe("# My Tetris guide\n");
    const customTetris = parseProject((await vfs.stat(tetrisPath))!.body as string);
    await vfs.patch(tetrisPath, {
      body: serializeProject({
        ...customTetris,
        resources: customTetris.resources?.map((resource) =>
          resource.name === "Help.md"
            ? { name: "Help.md", base64: btoa("# My Tetris guide\n") }
            : resource,
        ),
      }),
    });
    local.setItem("yore.wrench.examples-seed-version", "7");
    await seedSystemDefaults(assets);
    expect(
      parseProject((await vfs.stat(tetrisPath))!.body as string).resources?.find(
        (resource) => resource.name === "Help.md",
      ),
    ).toEqual({ name: "Help.md", text: "# My Tetris guide\n" });

    // Retiring Reaction Test does not delete a project someone has edited.
    const editedReaction = `${EXAMPLES_FOLDER}/Games/Reaction Test.wrench`;
    await vfs.write(editedReaction, { type: "wrench", creator: "wrench", body: "My version" });
    local.setItem("yore.wrench.examples-seed-version", "5");
    await seedSystemDefaults(assets);
    expect((await vfs.stat(editedReaction))?.body).toBe("My version");

    // Version 3 profiles receive the eight newly shipped games, while a
    // previously removed example remains removed and an edit survives.
    const newGame = SAMPLES.find((sample) => sample.file === "arkanoid.wrench")!;
    await vfs.remove(examplePath(newGame));
    local.setItem("yore.wrench.examples-seed-version", "3");
    await seedSystemDefaults(assets);
    expect(await vfs.stat(examplePath(newGame))).not.toBeNull();
    expect(await vfs.stat(examplePath(bill))).toBeNull();
    expect((await vfs.stat(examplePath(hello)))?.body).toBe("user-edited project");

    // Preview profiles may hold v10 copies. Upgrade their metadata without
    // replacing edits, changing file identity, or restoring removed examples.
    const oldGameCopies = [
      ["arkanoid.wrench", "arkanoid-app", "f_desktop"],
      ["asteroids.wrench", "asteroids-app", "f_window"],
      ["chomp.wrench", "chomp-app", "f_desktop"],
      ["invaders.wrench", "invaders-app", "f_desktop"],
      ["mines.wrench", "mines-app", "f_desktop"],
      ["pinball.wrench", "pinball", "f_game"],
      ["reversi.wrench", "reversi", "f_game"],
      ["walls.wrench", "walls-app", "f_desktop"],
    ] as const;
    const gameIds = new Map<string, string | undefined>();
    for (const [file, target, startup] of oldGameCopies) {
      const sample = SAMPLES.find((item) => item.file === file)!;
      const path = examplePath(sample);
      const entry = await vfs.stat(path);
      gameIds.set(file, entry?.id);
      let body = (entry!.body as string)
        .replace("version: 11", "version: 10")
        .replace(`  defaultTarget: ${target}`, `  startup: ${startup}`);
      if (startup === "f_desktop") body = body.replace("  app:\n", "  app:\n    kind: wallpaper\n");
      if (file === "arkanoid.wrench") body = body.replace("Bounce a ball", "My edited ball");
      await vfs.patch(path, { body });
    }
    local.setItem("yore.wrench.examples-seed-version", "4");
    await seedSystemDefaults(assets);
    for (const [file, target] of oldGameCopies) {
      const sample = SAMPLES.find((item) => item.file === file)!;
      const entry = await vfs.stat(examplePath(sample));
      expect(entry?.id).toBe(gameIds.get(file));
      expect(entry?.body).toContain(`defaultTarget: ${target}`);
      expect(entry?.body).toStartWith("version: 11\n");
    }
    expect((await vfs.stat(examplePath(newGame)))?.body).toContain("My edited ball");
    expect(await vfs.stat(examplePath(bill))).toBeNull();

    // Upgrade an existing profile without resetting its customized folders.
    local.removeItem("yore.buzz-startup-migration-version");
    await vfs.remove("/Home/Library/Startup/Buzz");
    await vfs.remove("/Home/Library/Startup/Tips");
    await vfs.mkAlias("/Home/Desktop/Buzz", "/Apps/Internet/Buzz.app");
    await vfs.write("/Home/Desktop/Keep me", { type: "note", body: "My desktop" });
    await vfs.write("/Home/Library/Startup/Custom", { type: "shortcut", target: "calc:" });
    await seedSystemDefaults(assets);
    expect((await vfs.stat("/Home/Library/Startup/Buzz"))?.target).toBe("buzz:");
    expect(await vfs.stat("/Home/Desktop/Buzz")).toBeNull();
    expect(await vfs.stat("/Home/Library/Startup/Tips")).toBeNull();
    expect(await vfs.stat("/Home/Desktop/Keep me")).not.toBeNull();
    expect((await vfs.stat("/Home/Library/Startup/Custom"))?.target).toBe("calc:");

    // Existing desktops gain the shortcut once, without a desktop reset.
    await vfs.remove("/Home/Desktop/Wrench Examples");
    local.removeItem("yore.wrench-examples-shortcut-version");
    await seedSystemDefaults(assets);
    expect((await vfs.stat("/Home/Desktop/Wrench Examples"))?.target).toBe(
      "/Home/Documents/Wrench/Examples",
    );
    expect(await vfs.stat("/Home/Desktop/Keep me")).not.toBeNull();
    await vfs.remove("/Home/Desktop/Wrench Examples");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Desktop/Wrench Examples")).toBeNull();

    // After migration, a user's choice to remove startup or restore the alias persists.
    await vfs.remove("/Home/Library/Startup/Buzz");
    await vfs.mkAlias("/Home/Desktop/Buzz", "/Apps/Internet/Buzz.app");
    await seedSystemDefaults(assets);
    expect(await vfs.stat("/Home/Library/Startup/Buzz")).toBeNull();
    expect((await vfs.stat("/Home/Desktop/Buzz"))?.target).toBe("/Apps/Internet/Buzz.app");

    // Existing starter pages gain request identity without losing authored text.
    for (const path of ["/Home/Site/index.md", "/Home/Library/Web/Public/index.md"]) {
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
    local.setItem("yore.site-seed-version", "3");
    await seedSystemDefaults(assets);
    for (const path of ["/Home/Site/index.md", "/Home/Library/Web/Public/index.md"]) {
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
    local.setItem("yore.site-seed-version", "4");
    await seedSystemDefaults(assets);
    const upgradedSignedPage = (await vfs.stat("/Home/Site/index.md"))?.body as string;
    const upgradedRender = await renderPage(upgradedSignedPage, { storeOverlay, preview: true });
    expect(upgradedRender).toContain(`data-key="${key}" data-signature="${signature}"`);
    expect(upgradedSignedPage).toContain(".guestbook-proof:is(:hover, :focus-visible)::after");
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
