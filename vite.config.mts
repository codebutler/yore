import fs from "node:fs";
import path from "node:path";
import { defineConfig, type HmrContext, type Plugin } from "vite";

const root = import.meta.dirname;
// Per-module revision of every app-local module (absolute file path → stamp).
// Bumped for the edited file and its app-local importers only, so an edit to
// view.ts re-evaluates view.ts + index.ts while store.ts keeps its URL — and
// therefore its module identity and state. See handleHotUpdate.
const moduleRevisions = new Map<string, number>();

/** `js/apps/<id>` root + id when `file` lives under an app, else null. */
function appOf(file: string): { id: string; appRoot: string; isIndex: boolean } | null {
  const relative = path.relative(root, file).split(path.sep).join("/");
  const match = relative.match(/^js\/apps\/([^/]+)\/(.+)$/);
  if (!match) return null;
  return {
    id: match[1],
    appRoot: path.join(root, "js", "apps", match[1]),
    isIndex: match[2] === "index.ts",
  };
}
const rawRuntimeAssets = new Map([
  ["/movies/starwars", { file: "movies/starwars", type: "text/plain; charset=utf-8" }],
  [
    "/vendor/curl-wasi/cacert.pem",
    { file: "vendor/curl-wasi/cacert.pem", type: "application/x-pem-file" },
  ],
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
      const app = appOf(cleanImporter);
      if (!app) return;

      const cleanSource = source.split("?", 1)[0];
      const resolved = path.resolve(path.dirname(cleanImporter), cleanSource);
      if (resolved !== app.appRoot && !resolved.startsWith(app.appRoot + path.sep)) return;
      if (resolved === path.join(app.appRoot, "index.ts")) return;

      // Only the modules an edit reached carry a fresh stamp; the rest keep
      // their existing URL and stay the same live module instance.
      const revision = moduleRevisions.get(resolved) ?? 0;
      return `${resolved}?yore-app-rev=${revision}`;
    },

    handleHotUpdate(ctx: HmrContext) {
      const app = appOf(ctx.file);
      const isAppSource =
        app && /\.(?:js|ts|tsx)$/.test(ctx.file) && !/[/\\]manifest\.(?:js|ts)$/.test(ctx.file);
      if (app && isAppSource) {
        // The edited file plus every app-local module that (transitively)
        // imports it, stopping at index.ts — the entry the client re-imports.
        const revision = Date.now();
        const seen = new Set<string>();
        const visit = (file: string) => {
          if (seen.has(file)) return;
          seen.add(file);
          if (file === path.join(app.appRoot, "index.ts")) return;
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
        ctx.server.ws.send({
          type: "custom",
          event: "yore:app-update",
          data: { id: app.id, revision },
        });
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
            attrs: { type: "module", src: "/js/dev-hmr-client.ts" },
            injectTo: "head",
          },
        ],
      };
    },
  };
}

export default defineConfig({
  root,
  appType: "mpa",
  assetsInclude: ["**/*.pem"],
  plugins: [yoreHmr()],
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "/js/ui",
  },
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
