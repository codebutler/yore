// The macOS app's optional bindings, each on its own.

import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLink } from "../../../../sdk/platform/link-opener.ts";
import { bunRealFileOperations } from "../../../../sdk/platform/native/real-files.ts";
import { bindFileSystem } from "../../../../sdk/system/files/internal/files-binding.ts";
import { createRealFileSystem } from "../../../../sdk/system/files/internal/real-file-system.ts";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { testHostPlatform } from "../../../test-host-platform.ts";
import type { SingleAppHost } from "../runtime.ts";
import bindLinkOpener from "./link-opener.ts";
import { placeDroppedFiles } from "./external-files.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function hostWith(openHttp: (url: string) => void): SingleAppHost {
  const screen = recordingWindowEnvironment();
  cleanups.push(() => {
    screen.environment.dispose();
  });
  return {
    environment: screen.environment,
    platform: {
      ...testHostPlatform({ isApple: true }).platform,
      openHttp(url) {
        openHttp(url);
        return Promise.resolve({ disposition: "delegated", target: "external-os" });
      },
    },
    clipboard: null,
    audio: null,
    provide: () => () => {},
  };
}

test("the link opener sends a web address to the Mac's browser, until it is released", async () => {
  const opened: string[] = [];
  const release = await bindLinkOpener(hostWith((url) => opened.push(url)));
  openLink("https://example.com/");
  expect(opened).toEqual(["https://example.com/"]);
  await release();
  expect(() => {
    openLink("https://example.com/");
  }).toThrow("Link opener is not bound");
});

test("a dropped file keeps its own path; one with none is copied to the Desktop", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "yore-drop-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const desktop = join(root, "Desktop");
  const files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => root },
    appDataRoot: join(root, "support"),
  });
  cleanups.push(bindFileSystem(files));
  await files.mkdir(desktop);
  const bytes = new TextEncoder().encode("hello");
  const paths = await placeDroppedFiles(
    [
      { name: "kept.txt", mime: "text/plain", bytes, path: "/Users/someone/kept.txt" },
      { name: "note.txt", mime: "text/plain", bytes },
      { name: "folder", children: [{ name: "inner.txt", mime: "text/plain", bytes }] },
    ],
    () => desktop,
  );
  expect(paths[0]).toBe("/Users/someone/kept.txt");
  expect(paths[1]).toBe(join(desktop, "note.txt"));
  expect(await readFile(join(desktop, "note.txt"), "utf8")).toBe("hello");
  expect((await stat(join(desktop, "folder"))).isDirectory()).toBe(true);
  expect(await readFile(join(desktop, "folder", "inner.txt"), "utf8")).toBe("hello");
});
