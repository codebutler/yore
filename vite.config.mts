import fs from "node:fs";
import path from "node:path";
import { defineConfig, type HmrContext, type Plugin } from "vite";

const root = import.meta.dirname;
const appRevisions = new Map<string, number>();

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
        if (pathname !== "/__yore_boot.js") {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/javascript");
        res.setHeader("Cache-Control", "no-store");
        res.end(fs.readFileSync(path.join(root, "boot.js")));
      });
    },

    resolveId(source, importer) {
      if (!importer || !source.startsWith(".")) return;
      const cleanImporter = importer.split("?", 1)[0];
      const match = cleanImporter.match(/[/\\]js[/\\]apps[/\\]([^/\\]+)[/\\]/);
      if (!match) return;

      const appRoot = path.join(root, "js", "apps", match[1]);
      const cleanSource = source.split("?", 1)[0];
      const resolved = path.resolve(path.dirname(cleanImporter), cleanSource);
      if (resolved !== appRoot && !resolved.startsWith(appRoot + path.sep)) return;
      if (resolved === path.join(appRoot, "index.ts")) return;

      // Every app-local module in one generation shares a revision query.
      // Updating a leaf therefore creates a fresh app graph while imports of
      // shared shell/toolkit modules keep their original singleton identity.
      const revision = appRevisions.get(match[1]) ?? 0;
      return `${resolved}?yore-app-rev=${revision}`;
    },

    handleHotUpdate(ctx: HmrContext) {
      const relative = path.relative(root, ctx.file).split(path.sep).join("/");
      const appSource = relative.match(/^js\/apps\/([^/]+)\/.+\.(?:js|ts|tsx)$/);
      const isAppSource = appSource && !/\/manifest\.(?:js|ts)$/.test(relative);
      if (isAppSource) {
        const revision = Date.now();
        appRevisions.set(appSource[1], revision);
        ctx.server.ws.send({
          type: "custom",
          event: "yore:app-update",
          data: { id: appSource[1], revision },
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
