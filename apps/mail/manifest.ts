import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Mail",
  kind: "app",
  category: "internet",
  icon: "px-mail",
  fileIcon: "px-mail",
  description: "Email client.",
  credits: [CREDITS.trystero, CREDITS.nobleSecp],
  keywords: ["email", "mail", "inbox", "messages", "gmail", "outlook"],
  opens: ["mail"],
  help: "apps/mail/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
  verbs: {
    compose: {
      description: "Open a new compose window, optionally pre-filled.",
      args: {
        to: { type: "string", optional: true },
        toName: { type: "string", optional: true },
        subject: { type: "string", optional: true },
        body: { type: "string", optional: true },
        draftId: { type: "string", optional: true },
        kind: { type: "string", optional: true },
      },
    },
  },

  events: {
    received: {
      description: "An incoming mail envelope was decrypted and persisted to the inbox.",
      payload: {
        from: { type: "string" },
        subject: { type: "string" },
        body: { type: "string" },
      },
    },
  },
};
