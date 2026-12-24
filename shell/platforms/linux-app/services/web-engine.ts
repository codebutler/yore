// Web pages in a packaged app: WebKit, in Surf's tabs and in any WebView
// (sdk/lib/webkit/). Nothing of it is loaded or started before the first page
// is shown, so an app that only may show one is as light as before.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { WebEngine } from "../../../../sdk/platform/native/linux/webkit/engine.ts";
import { playsMedia } from "../../../../sdk/platform/native/linux/webkit/media.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { preferences } from "../../../../sdk/platform/preferences.ts";
import type { WebHost } from "../../../../sdk/lib/webkit/page-canvas.ts";
import type { SingleAppBinding, SingleAppHost } from "../../macos-app/runtime.ts";
import { createPageAsker, type PageAsker } from "../../../../sdk/lib/webkit/asker.ts";
import { linuxYoreFolders } from "../folders.ts";

/** Whether WebKit's processes can be shut in: without that it ends the whole
 *  app, so it is asked first. */
function sandboxWorks(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      "bwrap",
      ["--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev", "true"],
      { timeout: 10_000 },
      (error) => {
        if (error) console.error("[web] the sandbox does not work:", error.message);
        resolve(!error);
      },
    );
  });
}

async function start(
  app: SingleAppHost,
  graphics: string,
  asker: PageAsker,
): Promise<{ engine: WebEngine; dispose: () => void }> {
  const lib = dirname(process.execPath);
  const library = join(lib, "libyore-web.so");
  if (!existsSync(library)) throw new Error("This copy of Yore can't show web pages.");
  if (!(await sandboxWorks()))
    throw new Error(
      "Web pages can't be shown safely on this computer. Surf's Help says how to change that.",
    );
  const [
    { startWebEngine },
    { WEB_SCHEMES, answerAddress },
    { createNativeWebDocumentHost },
    { NO_MEDIA_STYLE },
    plays,
  ] = await Promise.all([
    import("../../../../sdk/platform/native/linux/webkit/engine.ts"),
    import("../../../../sdk/lib/webkit/addresses.ts"),
    import("../../../../sdk/platform/native/web-document-host.ts"),
    import("../../../../sdk/lib/webkit/failure-page.ts"),
    playsMedia(),
  ]);
  const read = (path: string) => app.environment.services.assets.read(path);
  const documents = createNativeWebDocumentHost(read, { ownLinks: true });
  const folders = xdgFolders(process.env, homedir());
  const data = join(linuxYoreFolders(folders).appData, app.app.id, "Web");
  const cache = join(folders.cache, "yore", app.app.id, "web");
  for (const folder of [data, cache]) mkdirSync(dirname(folder), { recursive: true });
  const engine = startWebEngine({
    library,
    graphics,
    modules: join(lib, "web"),
    folders: { data, cache },
    schemes: WEB_SCHEMES,
    languages: [(process.env["LC_ALL"] ?? process.env["LANG"] ?? "").replace(/\..*$/, "")]
      .filter((name) => /^[a-z]{2,3}(_|$)/i.test(name))
      .map((name) => name.replace("_", "-")),
    noMedia: plays ? undefined : NO_MEDIA_STYLE,
    request: (request) => asker.answer(() => answerAddress(request, documents, read)),
    copied: (text) => {
      void import("../../../../sdk/system/clipboard.ts").then((clipboard) =>
        clipboard.writeSystemClipboardRaw(text),
      );
    },
    replace: async (made, path) =>
      (await import("../../../../sdk/lib/webkit/downloads.ts")).replaceByDownload(made, path),
  });
  process.once("exit", () => {
    engine.end();
  });
  const theme = () => {
    const { colorScheme, reducedMotion } = preferences().read();
    engine.theme(colorScheme === "dark", reducedMotion);
  };
  theme();
  return { engine, dispose: preferences().subscribe(theme) };
}

const bindWebEngine: SingleAppBinding = (app) => {
  const { ffiLibrary, pictures } = app;
  if (!ffiLibrary || !pictures) return () => {};
  let started: ReturnType<typeof start> | null = null;
  const asker = createPageAsker();
  const host: WebHost = {
    async engine() {
      asker.opened();
      started ??= start(app, ffiLibrary, asker);
      try {
        return (await started).engine;
      } catch (error) {
        // Asked again, it looks again.
        started = null;
        throw error;
      }
    },
    opened: () => {
      asker.opened();
    },
    claim: (take, handOver) => pictures.claim(take, handOver),
  };
  const release = app.provide("engines", {
    // Surf asks for its browser engine by the name it had first.
    engine: (kind) =>
      kind === "gecko"
        ? {
            label: "WebKit",
            start: async (canvas, load, events, signal, stage) =>
              (await import("../../../../sdk/lib/webkit/session.ts")).startWebSession(
                host,
                canvas,
                load,
                { signal, events, owner: () => stage.owner() },
              ),
          }
        : null,
    webContent: () => ({
      label: "page",
      start: async (canvas, page, events, signal, stage) => {
        const [{ startWebContent }, { withDocumentChrome }] = await Promise.all([
          import("../../../../sdk/lib/webkit/web-content.ts"),
          import("../../../../sdk/platform/native/linux/webkit/document-chrome.ts"),
        ]);
        return startWebContent(host, canvas, page, events, {
          signal,
          owner: () => stage.owner(),
          chrome: withDocumentChrome,
        });
      },
    }),
  });
  return () => {
    release();
    started?.then(
      ({ dispose }) => {
        dispose();
      },
      () => {},
    );
  };
};
export default bindWebEngine;
