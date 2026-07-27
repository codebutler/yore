export const manifest = {
  label: "Buzz",
  kind: "app",
  category: "internet",
  icon: "px-buzz",
  description: "Instant messenger for chatting with peers.",
  keywords: [
    "chat",
    "im",
    "instant messenger",
    "aim",
    "messaging",
    "friends",
    "buddies",
    "buzz",
    "buzz",
    "peers",
    "talk",
  ],
  help: "js/apps/buzz/help.md",
  module: () => import("./index.ts"),

  // Guest IRC + classic AIM (OSCAR) bridge — see
  // docs/superpowers/specs/2026-07-26-buzz-irc-oscar-proxy-design.md
  proxy: {
    identity: "buzz",
    listen: [
      { port: 6667, protocol: "irc" },
      { port: 5190, protocol: "oscar" },
      { port: 5191, protocol: "oscar" },
      { port: 5192, protocol: "oscar" },
      { port: 5193, protocol: "oscar" },
    ],
    dns: { zone: "buzz.internal" },
    module: () => import("../../buzz/proxy/index.ts"),
  },

  // Scriptable surface — see docs/cross-app-scripting.md §7.
  verbs: {
    openIm: {
      description: "Open an IM window with the given peer.",
      args: { pubkey: { type: "string" } },
    },
  },

  // Chat events mirrored onto the bus by rooms.js (topics buzz.text /
  // buzz.join / buzz.part). Buzz's own Chat.on prelude sugar and any
  // stdlib script's Bus.on subscribe to these; declaring them here makes
  // them app-owned so scripts can't forge them with Bus.emit.
  events: {
    text: {
      description: "A chat message arrived in a joined room (own messages excluded).",
      payload: { chan: "string", nick: "string", text: "string" },
    },
    join: {
      description: "A peer joined a room.",
      payload: { chan: "string", nick: "string", text: "string" },
    },
    part: {
      description: "A peer left a room.",
      payload: { chan: "string", nick: "string", text: "string" },
    },
    input: {
      description: "The local user sent a line in a room (fires before the message goes out).",
      payload: { chan: "string", nick: "string", text: "string" },
    },
    private: {
      description: "A direct message (IM) arrived from a peer.",
      payload: { chan: "string", nick: "string", text: "string", buddy: "string" },
    },
    action: {
      description: "A peer sent an action (mIRC /me) in a joined room (own actions excluded).",
      payload: { chan: "string", nick: "string", text: "string" },
    },
  },
};
