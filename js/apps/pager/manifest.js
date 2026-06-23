export const manifest = {
  label: "Pager",
  kind: "app",
  category: "internet",
  icon: "px-pager",
  description: "Instant messenger for chatting with peers.",
  keywords: [
    "chat",
    "im",
    "instant messenger",
    "aim",
    "messaging",
    "friends",
    "buddies",
    "pager",
    "buzz",
    "peers",
    "talk",
  ],
  help: "js/apps/pager/help.md",
  module: () => import("./index.js"),

  // Scriptable surface — see docs/cross-app-scripting.md §7.
  verbs: {
    openIm: {
      description: "Open an IM window with the given peer.",
      args: { pubkey: { type: "string" } },
    },
  },

  // Chat events mirrored onto the bus by rooms.js (topics pager.text /
  // pager.join / pager.part). Pager's own Chat.on prelude sugar and any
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
