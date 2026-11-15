// Chirp — Nostr microblog (over the system Nostr service, sdk/system/nostr.ts). DOM-free lifecycle over the
// sdk/gui toolkit: view.ts builds the main pager window, compose-view.ts the
// New Chirp / Re: / Quote: windows this module mounts, store.ts owns the
// reactive domain model, chirp-window.ts holds the profile and settings
// dialogs and the composer's file picker + @mention popover.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import {
  mountToolkitWindow,
  onWindowClose,
  toolkitApp,
} from "../../sdk/system/windows/toolkit-app.ts";
import { closeWindow, showWindowGroup } from "../../sdk/system/windows.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { toggleAppVisibility } from "../../sdk/system/apps.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import * as tray from "../../sdk/system/tray.ts";
import { start as netStart, stop as netStop } from "./service/net.ts";
import {
  TOPIC_BLOCKS_CHANGED,
  TOPIC_FOLLOWS_CHANGED,
  TOPIC_LISTS_CHANGED,
  TOPIC_MUTES_CHANGED,
} from "./service/lists.ts";
import { decodeNpubOrHex, parseNostrUri, watchDms } from "../../sdk/system/nostr.ts";
import { createChirpStore } from "./store.ts";
import { buildChirpView, type ChirpViewHandle } from "./view.ts";
import { buildComposeView, composeLabel, type ComposeRequest } from "./compose-view.ts";

const APP_ID = "chirp";
const TRAY_ID = "chirp";

export function create(context: AppFactoryContext) {
  const retirement = new AsyncRetirement();
  let quitting = false;
  const isLive = (): boolean => !quitting;
  const store = createChirpStore();
  const cleanups: Array<() => void> = [];
  let netStarted = false;
  let hydrated = false;
  let subscribed = false;

  function ensureTray(show: () => Promise<unknown>): void {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Chirp",
      icon: "px-twitter",
    });
    tray.onClick(TRAY_ID, () => {
      if (isLive()) retirement.own(show());
    });
  }

  function updateTrayBadge(): void {
    const n = store.unread();
    if (tray.has(TRAY_ID)) {
      try {
        tray.update(TRAY_ID, { attention: n > 0, label: n > 0 ? `Chirp (${String(n)})` : "Chirp" });
      } catch {
        /* */
      }
    }
  }

  function subscribeBus(view: ChirpViewHandle): void {
    if (subscribed) return;
    subscribed = true;
    cleanups.push(
      busOn(TOPIC_FOLLOWS_CHANGED, () => {
        if (isLive()) retirement.own(store.refreshFollows());
      }),
    );
    cleanups.push(
      busOn(TOPIC_BLOCKS_CHANGED, () => {
        if (isLive()) retirement.own(store.refreshBlocks());
      }),
    );
    cleanups.push(
      busOn(TOPIC_MUTES_CHANGED, () => {
        if (isLive()) retirement.own(store.refreshMutes());
      }),
    );
    cleanups.push(
      busOn(TOPIC_LISTS_CHANGED, () => {
        if (isLive()) view.refreshLists();
      }),
    );
    const dms = watchDms(() => {
      if (!isLive()) return;
      updateTrayBadge();
      view.bumpStatus();
    });
    retirement.own(dms);
    cleanups.push(() => {
      // Acquisition failure belongs to the original receipt above; this
      // release receipt owns cancellation failure without duplicating it.
      retirement.own(
        dms.then(
          (sub) => {
            sub.cancel();
          },
          () => {},
        ),
      );
    });
  }

  // Posting, replying and quoting each pop out a small window of their own,
  // the way an IM opens one. They belong to the app, so quitting sweeps them.
  let composeSeq = 0;
  async function openCompose(request: ComposeRequest): Promise<void> {
    if (!isLive()) return;
    const seq = ++composeSeq;
    let winRef: Window | null = null;
    const { win, value } = await mountToolkitWindow(
      {
        app: APP_ID,
        title: "chirp:compose:" + String(seq),
        label: composeLabel(store, request),
        minimized: true,
        isolated: true,
        width: 360,
        height: request.kind === "new" ? 250 : 290,
        minWidth: 280,
        minHeight: 200,
      },
      (window) =>
        buildComposeView(window, {
          store,
          request,
          onDone: () => {
            if (winRef) return closeWindow(winRef);
            return;
          },
        }),
    );
    winRef = win;
    if (!isLive()) {
      value?.dispose();
      await closeWindow(win);
      return;
    }
    onWindowClose(win, () => value?.dispose());
    showWindowGroup(win);
    const focusTimer = setTimeout(() => {
      if (isLive() && win.lifecycle === "mounted") value?.focus();
    }, 80);
    win.own(() => {
      clearTimeout(focusTimer);
    });
  }

  const app = toolkitApp<ChirpViewHandle>(
    context,
    {
      app: APP_ID,
      title: "Chirp",
      label: "Chirp",
      singleton: true,
      minimized: true,
      hideOnClose: true,
      width: 410,
      height: 600,
      // The six tabs, Find and Me pinned at the end, fit from ~396px (measured
      // with a one-digit Mentions badge); 400 leaves room for two digits.
      // Narrower, the trailing tabs would fold into the strip's » menu.
      minWidth: 400,
      minHeight: 420,
    },
    (window) =>
      buildChirpView(window, {
        store,
        compose: (request) => {
          const completion = openCompose(request);
          retirement.own(completion);
          return completion;
        },
      }),
    {
      async onShow(view) {
        if (!isLive()) return;
        ensureTray(() =>
          toggleAppVisibility(APP_ID).then(() => {
            if (isLive() && app.isVisible()) app.active()?.openNotifications();
          }),
        );
        subscribeBus(view);
        if (!hydrated) {
          hydrated = true;
          const hydration = store.hydrate();
          retirement.own(hydration);
          await hydration;
        }
        if (!isLive()) return;
        view.bumpStatus();
        if (!netStarted) {
          netStarted = true;
          const startup = netStart({
            onEvent: (ev) => {
              if (!isLive()) return;
              store.ingestEvent(ev);
              updateTrayBadge();
              app.active()?.bumpStatus();
            },
            onProfile: (ev) => {
              if (isLive()) store.ingestProfile(ev);
            },
            onRoster: (r) => {
              if (!isLive()) return;
              store.setRoster(r);
              app.active()?.bumpStatus();
            },
          });
          retirement.own(startup);
          await startup;
          if (isLive()) view.bumpStatus();
        }
      },
      async onQuit(view) {
        quitting = true;
        let failed = false;
        let primary: unknown;
        try {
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
        } catch (error) {
          failed = true;
          primary = error;
        }
        try {
          await retirement.settled();
        } catch (cleanup) {
          if (failed && cleanup !== primary)
            throw new AggregateError(
              [primary, cleanup],
              "Chirp shutdown and resource retirement failed",
            );
          throw cleanup;
        }
        if (failed) throw primary;
      },
    },
  );

  return {
    ...app,
    async openUrl(url: unknown) {
      if (!isLive()) return;
      await app.show();
      if (!isLive()) return;
      // Foreign deep-link callers retain native String normalization and coercion errors.
      // oxlint-disable-next-line typescript/no-base-to-string
      const u = String(url || "");
      // NIP-21 nostr:… / bare bech32
      if (/^nostr:/i.test(u) || /^(npub|note|nevent|nprofile)1/i.test(u)) {
        const parsed = parseNostrUri(u);
        if (parsed?.noteId) {
          app.active()?.openThread(parsed.noteId);
          return;
        }
        if (parsed?.pubkey) {
          app.active()?.openProfileByPk(parsed.pubkey);
          return;
        }
      }
      // chirp:dm?pk= / chirp:dm?npub=
      const dm = /(?:[?&](?:pk|npub)=)([A-Za-z0-9]+)/.exec(u);
      if (/^chirp:dm/i.test(u) || /[?&]dm=1/.test(u)) {
        const value = dm?.[1];
        const pk = value === undefined ? null : decodeNpubOrHex(value);
        if (pk) app.active()?.openMessages?.(pk);
        else app.active()?.openMessages?.();
        return;
      }
      // chirp:note?id=
      const note = /[?&](?:id|note)=([0-9a-fA-F]{64})/.exec(u);
      if (note) {
        const id = note[1];
        if (id) app.active()?.openThread?.(id);
        return;
      }
      // chirp:user?pk= / npub=
      const m = /[?&](?:pk|npub)=([A-Za-z0-9]+)/.exec(u);
      if (m) {
        const value = m[1];
        if (value === undefined) return;
        const pk =
          decodeNpubOrHex(value) || (/^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : null);
        if (pk) app.active()?.openProfileByPk(pk);
      }
    },
    async openDm(pubkey: string) {
      if (!isLive()) return;
      await app.show();
      if (!isLive()) return;
      app.active()?.openMessages(pubkey);
    },
  };
}
