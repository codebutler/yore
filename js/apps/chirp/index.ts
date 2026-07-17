// Chirp — P2P microblog. DOM-free lifecycle over the sdk/gui toolkit: view.ts
// builds the widgets, store.ts owns the reactive domain model, chirp-window.ts
// is the small DOM driver for the media <input> + @mention popover. This file
// wires the window lifecycle (singleton, tray-resident), the net/bus
// subscriptions that feed the store, the tray icon, and offline backfill. Every
// cb-window handle is opaque; all UI lives in view.ts.

import { toolkitApp } from "../../gui-app.ts";
import { on as busOn } from "../../bus.ts";
import { current } from "../../identity.ts";
import * as tray from "../../taskbar/tray.ts";
import {
  start as netStart,
  stop as netStop,
  backfillFrom as netBackfillFrom,
  backfillAuthorVia as netBackfillAuthorVia,
  findRelay,
} from "../../chirp/net.ts";
import {
  TOPIC_BLOCKS_CHANGED,
  TOPIC_FOLLOWS_CHANGED,
  TOPIC_LISTS_CHANGED,
  TOPIC_MUTES_CHANGED,
} from "../../chirp/lists.ts";
import { createChirpStore } from "./store.ts";
import { buildChirpView, type ChirpViewHandle } from "./view.ts";

const APP_ID = "chirp";
const TRAY_ID = "chirp";

export function create() {
  const store = createChirpStore();
  const backfilled = new Set<string>(); // pubkeys backfilled this session
  const cleanups: Array<() => void> = [];
  let netStarted = false;
  let hydrated = false;
  let subscribed = false;

  function ensureTray(show: () => void): void {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Chirp",
      icon: "px-twitter",
      onClick: show,
    });
  }

  async function maybeBackfill(): Promise<void> {
    const roster = store.getRosterList();
    const online = new Set(roster.map((r) => r.pubkey));
    for (const r of roster) {
      if (!store.followSetHas(r.pubkey) || backfilled.has(r.pubkey)) continue;
      backfilled.add(r.pubkey);
      await netBackfillFrom(r.pubkey, store.lastTsForAuthor(r.pubkey));
    }
    const pubkey = current()?.signingPubkey;
    const relay = pubkey ? findRelay(pubkey) : null;
    if (!relay) return;
    for (const pk of store.followedPubkeys()) {
      if (online.has(pk) || backfilled.has(pk)) continue;
      backfilled.add(pk);
      await netBackfillAuthorVia(relay.pubkey, pk, store.lastTsForAuthor(pk));
    }
  }

  function subscribeBus(view: ChirpViewHandle): void {
    if (subscribed) return;
    subscribed = true;
    cleanups.push(busOn(TOPIC_FOLLOWS_CHANGED, () => store.refreshFollows()));
    cleanups.push(busOn(TOPIC_BLOCKS_CHANGED, () => store.refreshBlocks()));
    cleanups.push(busOn(TOPIC_MUTES_CHANGED, () => store.refreshMutes()));
    cleanups.push(busOn(TOPIC_LISTS_CHANGED, () => view.refreshLists()));
  }

  const app = toolkitApp<ChirpViewHandle>(
    {
      app: APP_ID,
      title: "Chirp",
      label: "Chirp",
      singleton: true,
      minimized: true,
      hideOnClose: true,
      width: 460,
      height: 600,
      minWidth: 360,
      minHeight: 420,
    },
    (chrome) => buildChirpView(chrome, { store }),
    {
      async onShow(view) {
        ensureTray(() => {
          void app.show();
          app.active()?.openNotifications();
        });
        subscribeBus(view);
        if (!hydrated) {
          hydrated = true;
          await store.hydrate();
        }
        view.bumpStatus();
        if (!netStarted) {
          netStarted = true;
          await netStart({
            onEvent: (ev) => {
              store.ingestEvent(ev);
              app.active()?.bumpStatus();
            },
            onProfile: (ev) => store.ingestProfile(ev),
            onRoster: (r) => {
              store.setRoster(r);
              void maybeBackfill();
              app.active()?.bumpStatus();
            },
          });
          view.bumpStatus();
        }
      },
      onQuit(view) {
        view.dispose();
        tray.remove(TRAY_ID);
        for (const fn of cleanups) {
          try {
            fn();
          } catch {}
        }
        cleanups.length = 0;
        netStop();
        store.revokeAvatarUrls();
        netStarted = false;
        hydrated = false;
        subscribed = false;
      },
    },
  );

  return {
    ...app,
    async openUrl(url: string) {
      // chirp:user?pk=<hex> — open a profile by pubkey.
      const m = /[?&]pk=([0-9a-fA-F]{64})/.exec(url || "");
      await app.show();
      if (m) app.active()?.openProfileByPk(m[1]);
    },
  };
}
