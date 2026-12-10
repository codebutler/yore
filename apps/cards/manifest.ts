export const manifest = {
  label: "Cards",
  kind: "app",
  category: "personal",
  icon: "px-contact",
  description: "Address book of contact cards.",
  keywords: ["contacts", "address book", "cards", "people", "rolodex", "phonebook", "addresses"],
  opens: ["card"],
  help: "apps/cards/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
  verbs: {
    openContact: {
      description:
        "Open the rolodex focused on the card whose Buzz or Mail pubkey matches. " +
        "Returns the card id, or null when no card carries that pubkey.",
      args: { pubkey: { type: "string" } },
      returns: { type: "string" },
    },
    addContact: {
      description: "Add a new contact card to the address book.",
      args: {
        name: { type: "string" },
        body: { type: "string", optional: true },
        buddiesPubkey: { type: "string", optional: true },
        mailPubkey: { type: "string", optional: true },
      },
      returns: { type: "string", description: "the new card id" },
    },
    focusCard: {
      description: "Show the rolodex focused on the card with the given id.",
      args: { id: { type: "string" } },
    },
  },

  events: {
    changed: {
      description: "The address book was saved (card added, edited, or deleted).",
      payload: {},
      topic: "yore.address-book.changed",
    },
  },
};
