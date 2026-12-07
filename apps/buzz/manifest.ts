import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Buzz",
  kind: "app",
  category: "internet",
  icon: "px-buzz",
  description: "Instant messenger for chatting with peers.",
  credits: [CREDITS.trystero, CREDITS.nobleSecp],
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
  help: "apps/buzz/help.md",
  module: () => import("./index.ts"),

  // Guest IRC + classic AIM (OSCAR) bridge — see
  // docs/superpowers/specs/2026-07-26-buzz-irc-oscar-proxy-design.md
  proxy: {
    identity: "yore",
    listen: [
      { port: 6667, protocol: "irc" },
      { port: 5190, protocol: "oscar" },
    ],
    dns: { zone: "buzz.internal" },
    module: () => import("../../sdk/system/chat-proxy/internal/index.ts"),
  },

  // Buzz's own Wren module, what a Buzz script imports (`import "buzz" for
  // Chat`); the Wren editors read it too.
  wrenModule: () => import("./scripts/prelude.ts").then((m) => m.PRELUDE),

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
  verbs: {
    openIm: {
      description: "Open an IM window with the given peer.",
      args: { pubkey: { type: "string" } },
    },
    openRoom: {
      description: "Join and open a Buzz chat room window.",
      args: {
        slug: { type: "string" },
        password: { type: "string", optional: true },
        topic: { type: "string", optional: true },
      },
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
