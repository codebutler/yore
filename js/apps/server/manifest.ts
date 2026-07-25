// Server — control panel for net-web's live web server. Inspect the data
// visitors see + interact with: the deployed file tree (/Home/Library/Web/
// Public), the live KV (Store.get / Store.set), a request log of who hit
// what, and the master serving on/off switch.
//
// Sibling to Weave (which is the *authoring* side). Edits in Weave land in
// /Home/Site; Publish mirrors that to /Home/Library/Web/Public, which is
// what THIS app inspects. Live KV is a separate concern from authored
// content — visitors generate it (hit counters, guestbook entries), and
// Weave's preview never touches it.
export const manifest = {
  label: "Server",
  kind: "app",
  category: "system",
  icon: "px-server",
  description: "Inspect + control the live web server: KV, files, request log, on/off.",
  keywords: [
    "server",
    "web",
    "netweb",
    "site",
    "live",
    "kv",
    "store",
    "log",
    "requests",
    "publish",
    "deploy",
    "host",
  ],
  help: "js/apps/server/help.md",
  module: () => import("./index.ts"),

  // Guest IPv6 bridge — data eager, handlers lazy (js/vnet/proxy/).
  proxy: {
    identity: "net-fs",
    listen: [
      { port: 80, protocol: "http" },
      { port: 8080, protocol: "http" },
    ],
    dns: { zone: "surf.internal" },
    module: () => import("../../net-web/proxy.ts"),
  },
};
