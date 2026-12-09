// Cards — Windows 1.0 Cardfile-style rolodex. Backed by sdk/system/contacts.js
// via store.ts; the UI is built on the sdk/gui toolkit (view.ts). Single
// window (singleton). This file is DOM-free — windowing goes through
// toolkitApp, everything else through store.ts (see the no-DOM gate,
// tsconfig.nodom.json).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { buildCardsView, type CardsView } from "./view.ts";
import {
  loadAll,
  getAllSync,
  makeBlankCard,
  normalizePubkey,
  isValidPubkey,
  flushSave,
} from "./store.ts";

export function create(context: AppFactoryContext) {
  const win = toolkitApp<CardsView>(
    context,
    {
      app: "cards",
      title: "Cards",
      label: "Cards",
      singleton: true,
      minimized: true,
      minWidth: 480,
      minHeight: 320,
      width: 640,
      height: 420,
    },
    (window) => buildCardsView(window),
    {
      async onShow(view) {
        await loadAll();
        view.focusTitle();
      },
      onQuit: (view) => {
        flushSave();
        view.dispose();
      },
    },
  );

  // ── Scripting verbs (manifest `verbs:`) — store-backed, work headless. ──
  async function openContact({ pubkey }: { pubkey: string }): Promise<string | null> {
    const norm = normalizePubkey(pubkey);
    await win.show();
    const deck = getAllSync();
    const hit = deck.find((c) => c.buddiesPubkey === norm || c.mailPubkey === norm);
    if (hit) win.active()?.selectCard(hit.id);
    return hit ? hit.id : null;
  }

  async function addContact(args: {
    name: string;
    body?: string;
    buddiesPubkey?: string;
    mailPubkey?: string;
  }): Promise<string> {
    await loadAll();
    const card = makeBlankCard();
    if (args.name) card.title = args.name;
    if (typeof args.body === "string") card.body = args.body;
    for (const field of ["buddiesPubkey", "mailPubkey"] as const) {
      const norm = normalizePubkey(args[field]);
      if (!norm) continue;
      if (!isValidPubkey(norm)) {
        throw new YoreError(`${field} must be 64 hex chars`, "BAD_ARGS");
      }
      card[field] = norm;
    }
    getAllSync().push(card);
    flushSave();
    return card.id;
  }

  async function focusCard(id: string): Promise<void> {
    await win.show();
    win.active()?.selectCard(id);
  }

  return { ...win, openContact, addContact, focusCard };
}
