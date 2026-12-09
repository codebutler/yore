import fs from "node:fs";
import path from "node:path";
import { defineConfig, type HmrContext, type Plugin } from "vite";
import { markDirectoryUrls, markTemplateUrls } from "./scripts/vite-directory-urls.mjs";
import { transform as transpileClassicWorker } from "./vendor/sucrase/sucrase.mjs";

const root = import.meta.dirname;
// Per-module revision of every app-local module (absolute file path → stamp).
// Bumped for the edited file and its app-local importers only, so an edit to
// view.ts re-evaluates view.ts + index.ts while store.ts keeps its URL — and
// therefore its module identity and state. See handleHotUpdate.
const moduleRevisions = new Map<string, number>();
let lastRevision = 0;

/** `apps/<dir>` root when `file` lives under an app directory, else null. */
function appDirOf(file: string): { dir: string; appRoot: string } | null {
  const relative = path.relative(root, file).split(path.sep).join("/");
  const match = relative.match(/^apps\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return { dir: match[1], appRoot: path.join(root, "apps", match[1]) };
}

/**
 * App entry modules, keyed by absolute file → registry app id. Read from the
 * shell's app table source, not guessed from the directory: a directory can
 * hold two apps (`mines` is the wallpaper at index.ts, `mines-app` the window
 * at app.ts), and the table is where an id meets its manifest's `module`
 * thunk. Re-read on every update so an added app is picked up without a
 * server restart.
 */
function appEntries(): Map<string, string> {
  const table = fs.readFileSync(path.join(root, "shell", "app-table.ts"), "utf8");
  // import { a as b, c } from "./apps/<dir>/manifest.ts"
  const bindings = new Map<string, { dir: string; exportName: string }>();
  for (const m of table.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["']\.\.\/apps\/([^/"']+)\/manifest\.(?:ts|js)["']/g,
  )) {
    for (const spec of m[1].split(",")) {
      const [exportName, local = exportName] = spec.trim().split(/\s+as\s+/);
      if (exportName) bindings.set(local.trim(), { dir: m[2], exportName: exportName.trim() });
    }
  }
  // APP_TABLE = { <id>: <binding>, "<id>": <binding>, … }
  // The table is `Object.freeze({ … })`, so it closes with `});`.
  const apps = table.match(
    /export const APP_TABLE[^=]*=\s*(?:Object\.freeze\()?\{([\s\S]*?)\n\}\)?;/,
  );
  const entries = new Map<string, string>();
  if (!apps) return entries;
  for (const m of apps[1].matchAll(/^\s*(?:"([^"]+)"|([\w-]+))\s*:\s*([\w$]+)\s*,/gm)) {
    const id = m[1] ?? m[2];
    const binding = bindings.get(m[3]);
    if (!binding) continue;
    const manifestPath = path.join(root, "apps", binding.dir, "manifest.ts");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = fs.readFileSync(manifestPath, "utf8");
    // The `module:` thunk inside `export const <exportName> = { … }`.
    const block = manifest.match(
      new RegExp(
        `export const ${binding.exportName}\\b[\\s\\S]*?module:\\s*\\(\\)\\s*=>\\s*import\\(["']\\./([^"']+)["']\\)`,
      ),
    );
    if (!block) continue;
    entries.set(path.join(root, "apps", binding.dir, block[1]), id);
  }
  return entries;
}
const rawRuntimeAssets = new Map([
  ["/vendor/dosbox/js-dos.js", { file: "vendor/dosbox/js-dos.js", type: "text/javascript" }],
  ["/vendor/dosbox/wdosbox.js", { file: "vendor/dosbox/wdosbox.js", type: "text/javascript" }],
  [
    "/vendor/dosbox/wdosbox.wasm.js",
    { file: "vendor/dosbox/wdosbox.wasm.js", type: "application/wasm" },
  ],
  [
    "/vendor/curl-wasi/cacert.pem",
    { file: "vendor/curl-wasi/cacert.pem", type: "application/x-pem-file" },
  ],
]);
const classicWorkers = new Set([
  "/sdk/lib/doom/internal/doom-worker.ts",
  "/sdk/platform/vendors/doom-pthread.ts",
  "/apps/dosbox/dosbox-worker.ts",
  "/apps/scummvm/scummvm-worker.ts",
  "/apps/tic80/tic80-worker.ts",
]);

function yoreHmr(): Plugin {
  return {
    name: "yore-app-hmr",
    enforce: "pre",

    configureServer(server) {
      // boot.js intentionally runs as a classic script. Vite's import analysis
      // otherwise injects an ESM helper beside its variable dynamic import,
      // making the classic script fail to parse. Serve this one bootstrap raw;
      // everything it imports still enters Vite's normal module pipeline.
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (pathname === "/__yore_boot.js") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/javascript");
          res.setHeader("Cache-Control", "no-store");
          res.end(fs.readFileSync(path.join(root, "boot.js")));
          return;
        }

        // These workers import classic Emscripten glue with importScripts().
        // Vite's import analysis injects an ESM helper beside their dynamic
        // adapter import; a classic Worker cannot parse that helper. Strip
        // TypeScript exactly as the production service worker does, then let
        // their dynamically imported adapters pass through Vite normally.
        if (classicWorkers.has(pathname)) {
          const source = fs.readFileSync(path.join(root, pathname.slice(1)), "utf8");
          const code = transpileClassicWorker(source, {
            transforms: ["typescript"],
            disableESTransforms: true,
            filePath: pathname,
          }).code;
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/javascript");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
          res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
          res.end(code);
          return;
        }

        // These checked-in runtime resources have intentionally unusual file
        // names. Serve the exact known paths before Vite's JS transform and
        // certificate deny-list middleware see them.
        const asset = rawRuntimeAssets.get(pathname);
        if (!asset) {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", asset.type);
        res.setHeader("Cache-Control", "no-store");
        res.end(fs.readFileSync(path.join(root, asset.file)));
      });
    },

    // Some checked-in bundles advertise sourcemaps that their distributions
    // omitted. Returning cleaned source from load() prevents Vite from trying
    // those dead trailers before transform hooks run; real/inline maps remain.
    load(id) {
      const file = id.split("?", 1)[0];
      if (!file.includes(`${path.sep}vendor${path.sep}`) || !/\.[cm]?js$/.test(file)) return;

      const code = fs.readFileSync(file, "utf8");
      const cleaned = code.replace(
        /^\s*\/\/[#@]\s*sourceMappingURL=([^\s]+)\s*$/gm,
        (directive, mapFile: string) => {
          if (mapFile.startsWith("data:")) return directive;
          return fs.existsSync(path.resolve(path.dirname(file), mapFile)) ? directive : "";
        },
      );
      return cleaned === code ? undefined : { code: cleaned, map: null };
    },

    // Why not Vite's own HMR graph: a real Vite update stamps `?t=` onto EVERY
    // transitive importer of the edited file (moduleGraph.invalidateModule
    // cascades through importers), so the re-fetched app index would import
    // `gui-app.ts?t=…` → `app-registry.ts?t=…` and the whole shell would load
    // a second time beside the live one — a second registry, a second
    // taskbar. So updates never enter Vite's graph (handleHotUpdate returns
    // []); app-local imports carry their own revision query instead.
    resolveId(source, importer) {
      if (!importer || !source.startsWith(".")) return;
      const cleanImporter = importer.split("?", 1)[0];
      const app = appDirOf(cleanImporter);
      if (!app) return;

      const cleanSource = source.split("?", 1)[0];
      const resolved = path.resolve(path.dirname(cleanImporter), cleanSource);
      if (resolved !== app.appRoot && !resolved.startsWith(app.appRoot + path.sep)) return;
      // Entry modules are imported by the registry (and re-imported by the
      // dev client under their own entry query); never fork them.
      if (appEntries().has(resolved)) return;

      // Only the modules an edit reached carry a fresh stamp; the rest keep
      // their existing URL and stay the same live module instance.
      const revision = moduleRevisions.get(resolved) ?? 0;
      return `${resolved}?yore-app-rev=${revision}`;
    },

    handleHotUpdate(ctx: HmrContext) {
      const app = appDirOf(ctx.file);
      const isAppSource =
        app && /\.(?:js|ts|tsx)$/.test(ctx.file) && !/[/\\]manifest\.(?:js|ts)$/.test(ctx.file);
      if (app && isAppSource) {
        // The edited file plus every app-local module that (transitively)
        // imports it, stopping at each registry entry module — those are what
        // the client re-imports, one update per app reached.
        const entries = appEntries();
        // Monotonic: two saves inside one clock tick must not share a stamp,
        // or the second re-import would hit the browser's module cache.
        const revision = (lastRevision = Math.max(Date.now(), lastRevision + 1));
        const seen = new Set<string>();
        const reached = new Set<string>();
        const visit = (file: string) => {
          if (seen.has(file)) return;
          seen.add(file);
          const id = entries.get(file);
          if (id) {
            reached.add(id);
            return;
          }
          moduleRevisions.set(file, revision);
          for (const mod of ctx.server.moduleGraph.getModulesByFile(file) ?? []) {
            for (const importer of mod.importers) {
              const importerFile = importer.file;
              if (importerFile && importerFile.startsWith(app.appRoot + path.sep))
                visit(importerFile);
            }
          }
        };
        visit(ctx.file);
        for (const id of reached) {
          const entry = [...entries].find(([, appId]) => appId === id)?.[0];
          if (!entry) continue;
          ctx.server.ws.send({
            type: "custom",
            event: "yore:app-update",
            data: {
              id,
              entry: "/" + path.relative(root, entry).split(path.sep).join("/"),
              revision,
            },
          });
        }
        if (reached.size === 0) {
          // No registry entry imports this file (yet): nothing live to rebuild.
          console.info(`[yore-app-hmr] ${path.relative(root, ctx.file)}: no app entry reached`);
        }
        return [];
      }

      // Shell, platform, manifest, stylesheet, worker, and service-worker
      // changes do not have a safe retained-state boundary. Let the browser
      // rebuild the desktop rather than mixing two copies of shared runtime
      // singletons (toolkit signals, the app registry, window surfaces, etc.).
      ctx.server.ws.send({ type: "full-reload", path: "*" });
      return [];
    },

    transformIndexHtml(html) {
      return {
        html: html.replace(/src="\/?boot\.js"/, 'src="/__yore_boot.js"'),
        tags: [
          {
            tag: "script",
            children: "window.__YORE_VITE_DEV__ = true;",
            injectTo: "head-prepend",
          },
          {
            tag: "script",
            attrs: { type: "module", src: "/shell/dev-hmr-client.ts" },
            injectTo: "head",
          },
        ],
      };
    },
  };
}

// Directory URLs and templates with a substitution stay the browser's to
// resolve (see scripts/vite-directory-urls.mjs).
function keepDirectoryUrls(): Plugin {
  return {
    name: "yore-keep-directory-urls",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("/node_modules/") || !/\.(?:[cm]?[jt]s)(?:\?|$)/.test(id)) return null;
      const directories = markDirectoryUrls(code);
      const marked = markTemplateUrls(directories ?? code) ?? directories;
      return marked == null ? null : { code: marked, map: null };
    },
  };
}

export default defineConfig({
  root,
  appType: "mpa",
  // Files an app fetches by `new URL(…, import.meta.url)` rather than imports:
  // Wrench's sample projects are YAML, which import analysis cannot lex.
  assetsInclude: ["**/*.pem", "**/*.wrench"],
  plugins: [yoreHmr(), keepDirectoryUrls()],
  // JSX in a .tsx compiles to the React bindings' `h(…)` (sdk/gui/react.ts),
  // as Sucrase does in sw.js / sdk/platform/transpile.ts.
  oxc: { jsx: { runtime: "classic", pragma: "h", pragmaFrag: "Fragment" } },
  server: {
    host: "127.0.0.1",
    port: 8000,
    strictPort: true,
    headers: {
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Document-Policy": "js-profiling",
    },
  },
});
