import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "YoreNet",
  kind: "app",
  category: "setting",
  icon: "px-modem",
  description:
    "YoreNet settings — fabric status, system identity, file sharing, web site, remote shell.",
  credits: [CREDITS.trystero, CREDITS.sshServer, CREDITS.nobleHashes],
  keywords: [
    "yorenet",
    "network",
    "p2p",
    "peer",
    "nostr",
    "trystero",
    "settings",
    "remote desktop",
    "preferences",
    "identity",
    "npub",
    "relay",
    "fabric",
    "ndk",
    "webrtc",
    "sharing",
    "name",
    "hostname",
    "neighbors",
    "telnet",
    "shell",
    "ssh",
    "folders",
    // folded in from the retired Server app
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
  help: "apps/settings-yorenet/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,

  // Guest IPv6 bridge — data eager, handlers lazy (sdk/system/vnet/internal/proxy/). Moved
  // verbatim from the retired Server app's manifest.
  proxy: {
    identity: "yore",
    // Neighbors read this computer's published site here.
    listen: [
      { port: 80, protocol: "http", neighbors: true },
      { port: 443, protocol: "https", neighbors: true },
    ],
    dns: { zone: "yore.internal" },
    module: () => import("../../sdk/system/web/proxy.ts"),
  },
};
