// The desktop's calendar engine: the event store under /Home/Library/calendar,
// invitations over YorePost, free/busy over YoreNet, shared calendars over
// sync, published calendars in a shared folder, subscriptions to neighbors'
// published files, and the reminders. One engine for every program that
// opens the calendar; it starts with the first and stops with the last.
//
// What the native Calendar app's lifecycle did while it ran is here, so a
// program over the calendar keeps it: the Inbox listener, republishing a
// published calendar two seconds after a change, reading subscriptions on
// open and every 15 minutes (and when the neighbor's folder changes), the
// Neighbors shares held mounted for them, and the sync status of shared
// calendars.

import { shownName } from "../../../std/shown-name.ts";
import { now } from "../../../std/time.ts";
import { on as busOn } from "../../../system/bus.ts";
import {
  list as listFiles,
  moveToTrash,
  readText,
  watch as watchFiles,
  type FileWatch,
} from "../../../system/files.ts";
import { publicIdentity } from "../../../system/identity.ts";
import { peers as mailPeers, send as sendMail } from "../../../system/mail.ts";
import { mountVolume, unmountVolume } from "../../../system/neighbors.ts";
import { getAppValue, setAppValue } from "../../../system/prefs.ts";
import { buddies } from "../../../system/presence.ts";
import { Buzz } from "../../../system/scripting/clients.ts";
import { fileSharing, sharedFolders } from "../../../system/sharing.ts";
import { createShare, invite, leaveShare, shares, type SyncShare } from "../../../system/sync.ts";
import { sharesAreKept } from "../../../system/sync/internal/keeping.ts";
import { subscribeSyncStatus } from "../../../system/sync/watch.ts";
import { dateTimeText, timeText } from "../../../system/time-format.ts";
import { propertyAt } from "../../../std/record.ts";
import { buildShareLink, SHARE_KIND, type SharePayload } from "./calendar-share.ts";
import { reconcileHiddenCalendars } from "./calendars.ts";
import type { CalendarCore, CoreFolder, CorePerson } from "./core.ts";
import { traceCalendar } from "./debug.ts";
import { cachedAnswer, createFreeBusy, getAudience, setAudience } from "./free-busy.ts";
import { parseCalendar } from "./ics.ts";
import {
  installInviteListener,
  respondToHeldEvent,
  sendCancel,
  sendCancelTo,
  sendCounter,
  sendInvite,
  sendUpdate,
} from "./invites.ts";
import { meetingPhase } from "./meeting.ts";
import {
  publicationIsShared,
  publicFolder,
  publishCalendar,
  published,
  republishAll,
  stopPublishing,
} from "./publishing.ts";
import { createCalendarReminders } from "./reminders.ts";
import { joinCalendarLink, joinedText, offerShareLink } from "./sharing.ts";
import {
  createCalendar,
  createEvent,
  createSubscription,
  deleteEvent,
  getAllSync,
  getEvent,
  getOwnEventsSync,
  listCalendars,
  loadAll,
  moveEventToCalendar,
  newId,
  refreshSubscription,
  resolveConflict,
  settleRooms,
  setCalendarInfo,
  TOPIC_EVENTS_CHANGED,
  updateEvent,
  watchVfs,
  type CalendarEventRecord,
  type CalendarFolder,
} from "./store.ts";
import { settleSubscriptionRefresh } from "./subscription-refresh-guards.ts";
import type { Audience } from "./free-busy-protocol.ts";

const REFRESH_MS = 15 * 60_000;
const REPUBLISH_MS = 2000;

function observe(completion: Promise<unknown>, label: string): void {
  void completion.catch((error: unknown) => {
    console.error(label, error);
  });
}

function isAudience(value: string): value is Audience {
  return value === "nobody" || value === "met" || value === "anyone";
}

function createDesktopCore(): { core: CalendarCore; start: () => Promise<void> } {
  let books = 0;
  let running = false;
  const listeners = new Set<(kind: string, id: string) => void>();
  const offs: (() => void)[] = [];
  let republishTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  const sourceWatches = new Map<string, FileWatch>();
  // The Neighbors shares held mounted for subscriptions: mounted when the
  // calendar opens or a subscription is refreshed, let go when it closes.
  // The 15-minute check tries one not reached yet this run; once reached,
  // it reads only what is still mounted, so an Eject is never undone.
  const heldShares = new Set<string>();
  const reached = new Set<string>();
  const syncingPaths = new Set<string>();
  let shareByRoot = new Map<string, SyncShare>();
  const freeBusy = createFreeBusy({ getEvents: () => getOwnEventsSync() });
  const reminders = createCalendarReminders({
    openRoom: (event) => {
      observe(openRoom(event, event.dtStart, event.dtEnd), "[calendar] meeting room failed:");
    },
  });

  const emit = (kind: string, id: string) => {
    for (const fn of listeners) fn(kind, id);
  };

  async function readShares(): Promise<void> {
    try {
      shareByRoot = new Map((await shares()).map((share) => [share.localRoot, share]));
    } catch (error) {
      traceCalendar("share list failed", String(error));
    }
  }

  async function openRoom(
    event: CalendarEventRecord,
    dtStart: number,
    dtEnd: number,
  ): Promise<void> {
    const meeting = event.meeting;
    if (!meeting?.password) return;
    const minutes = meetingPhase({ ...event, dtStart, dtEnd }, now()) === "over";
    traceCalendar("openRoom requested", meeting.room, minutes ? "minutes" : "join");
    await Buzz.openRoom({
      slug: meeting.room,
      password: meeting.password,
      topic: event.title || "(untitled event)",
    });
  }

  async function holdShares(ids?: string[]): Promise<void> {
    for (const folder of listCalendars()) {
      const source = folder.subscription?.source;
      if (!source || (ids && !ids.includes(folder.id))) continue;
      const result = await mountVolume(source, { holder: "calendar", prompt: false });
      if ("ok" in result) {
        heldShares.add(result.path);
        reached.add(folder.id);
      } else traceCalendar("subscription share not mounted", { source, result });
    }
  }

  const traceRefreshFailure = (id: string, error: unknown) => {
    traceCalendar("subscription refresh failed", { calendar: id, cause: String(error) });
  };

  async function refreshSubscriptions(): Promise<void> {
    for (const folder of listCalendars()) {
      const source = folder.subscription?.source;
      if (!source) continue;
      const dir = source.slice(0, source.lastIndexOf("/"));
      if (!sourceWatches.has(dir)) {
        try {
          await listFiles(dir);
          sourceWatches.set(
            dir,
            watchFiles(dir, () => {
              for (const current of listCalendars())
                if (current.subscription?.source.startsWith(dir + "/"))
                  void settleSubscriptionRefresh(
                    current.id,
                    () => refreshSubscription(current.id),
                    traceRefreshFailure,
                  );
            }),
          );
        } catch {
          /* polling covers hosts that are offline now */
        }
      }
      await settleSubscriptionRefresh(
        folder.id,
        () => refreshSubscription(folder.id),
        traceRefreshFailure,
      );
    }
  }

  async function start(): Promise<void> {
    if (running) return;
    running = true;
    await loadAll();
    observe(settleRooms(), "[calendar] meeting rooms were not settled:");
    await readShares();
    watchVfs();
    offs.push(
      busOn<{ kind?: string; id?: string } | undefined>(TOPIC_EVENTS_CHANGED, (payload) => {
        const kind = payload?.kind ?? "reload";
        if (kind.startsWith("calendar") || kind.startsWith("subscription") || kind === "reload")
          void readShares().then(() => {
            emit(kind, payload?.id ?? "");
          });
        else emit(kind, payload?.id ?? "");
        if (republishTimer) clearTimeout(republishTimer);
        republishTimer = setTimeout(() => {
          void republishAll(listCalendars());
        }, REPUBLISH_MS);
      }),
      sharedFolders.on(() => {
        emit("sharing", "");
      }),
      fileSharing.on(() => {
        emit("sharing", "");
      }),
      subscribeSyncStatus((path, state) => {
        if (state === "syncing-up" || state === "syncing-down") syncingPaths.add(path);
        else syncingPaths.delete(path);
        emit("sync", "");
      }),
    );
    try {
      offs.push(installInviteListener());
    } catch (error) {
      console.warn("[calendar] invitation listener failed:", error);
    }
    freeBusy.start();
    reminders.ensure();
    refreshTimer = setInterval(() => {
      observe(
        holdShares(
          listCalendars()
            .filter((folder) => folder.subscription && !reached.has(folder.id))
            .map((folder) => folder.id),
        ).then(() => refreshSubscriptions()),
        "[calendar] refresh poll failed:",
      );
    }, REFRESH_MS);
    await republishAll(listCalendars());
    observe(
      holdShares().then(() => refreshSubscriptions()),
      "[calendar] subscription refresh failed:",
    );
  }

  function stop(): void {
    if (!running) return;
    running = false;
    freeBusy.stop();
    reminders.dispose();
    for (const off of offs.splice(0)) off();
    if (republishTimer) clearTimeout(republishTimer);
    republishTimer = null;
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = null;
    for (const watch of sourceWatches.values()) watch.cancel();
    sourceWatches.clear();
    for (const path of heldShares)
      observe(unmountVolume(path, { holder: "calendar" }), "[calendar] unmount failed:");
    heldShares.clear();
    reached.clear();
  }

  function folder(id: string): CalendarFolder {
    const found = listCalendars().find((item) => item.id === id);
    if (!found) throw new Error(`Unknown calendar: ${id}`);
    return found;
  }

  async function ensureShare(target: CalendarFolder): Promise<SyncShare> {
    if (target.id === "mine" || target.pending || target.subscription)
      throw new Error("Choose a ready calendar other than My Calendar.");
    const existing = (await shares()).find((share) => share.localRoot === target.path);
    if (existing) return existing;
    const made = await createShare(target.name, { localRoot: target.path });
    await settleRooms();
    await readShares();
    return made;
  }

  async function linkFor(target: CalendarFolder): Promise<string> {
    const share = await ensureShare(target);
    return buildShareLink(await invite(share.id), target.name, target.color);
  }

  const core: CalendarCore = {
    now,
    text: { timeText, dateTimeText },
    async me() {
      const identity = await publicIdentity();
      return { pubkey: identity.pubkey, name: identity.screenName || "" };
    },
    events: () => getAllSync(),
    ownEvents: () => getOwnEventsSync(),
    event: (id) => getEvent(id),
    folders(): CoreFolder[] {
      return listCalendars().map((item) => {
        const share = shareByRoot.get(item.path);
        return {
          ...item,
          syncing:
            item.id !== "mine" &&
            [...syncingPaths].some(
              (path) => path === item.path || path.startsWith(item.path + "/"),
            ),
          share: share ? { owner: share.isOwner } : null,
        };
      });
    },
    newId,
    randomBytes(n) {
      const bytes = new Uint8Array(n);
      crypto.getRandomValues(bytes);
      return bytes;
    },
    create: (data, calendarId) => createEvent(data, { calendarId }),
    update: (id, patch) => updateEvent(id, patch),
    remove: (id) => deleteEvent(id),
    move: (id, calendarId) => moveEventToCalendar(id, calendarId),
    resolveConflict: (id, path) => resolveConflict(id, path),
    // sendInvite logs a letter that fails for one person; the save itself
    // does not fail over it, as in the native app.
    sendInvite: async (event, people) => {
      await sendInvite(event, people);
    },
    sendUpdate: (event, excluded, previous) => sendUpdate(event, excluded, previous),
    sendCancel: (event) => sendCancel(event),
    sendCancelTo: (event, removed, sequence) => sendCancelTo(event, removed, sequence),
    sendCounter: (event, dtStart, dtEnd) => sendCounter(event, dtStart, dtEnd),
    respond: (event, status) => respondToHeldEvent(event, status),
    openRoom,
    people(): Promise<CorePerson[]> {
      const people = new Map<string, CorePerson & { lastSeen: number }>();
      for (const peer of mailPeers())
        people.set(peer.pubkey, {
          pubkey: peer.pubkey,
          name: peer.screenName,
          online: false,
          lastSeen: peer.lastSeen,
        });
      for (const buddy of buddies.get())
        people.set(buddy.pubkey, {
          pubkey: buddy.pubkey,
          name: buddy.screenName || people.get(buddy.pubkey)?.name || "",
          online: buddy.status !== "offline",
          lastSeen: buddy.ts,
        });
      return Promise.resolve(
        [...people.values()]
          .sort(
            (a, b) =>
              Number(b.online) - Number(a.online) ||
              b.lastSeen - a.lastSeen ||
              a.pubkey.localeCompare(b.pubkey),
          )
          .map(({ pubkey, name, online }) => ({ pubkey, name, online })),
      );
    },
    audience: () => getAudience(),
    setAudience(value) {
      if (isAudience(value)) setAudience(value);
    },
    ask: (pubkeys, start, end) => freeBusy.ask(pubkeys, start, end),
    cachedAnswer: (pubkey, start, end) => cachedAnswer(pubkey, start, end),
    hidden() {
      const raw = getAppValue("calendar", "hiddenCalendars");
      const ids = Array.isArray(raw)
        ? raw.filter((id): id is string => typeof id === "string")
        : [];
      return [...reconcileHiddenCalendars(new Set(ids), listCalendars())];
    },
    setHidden(ids) {
      setAppValue("calendar", "hiddenCalendars", [...new Set(ids)]);
      emit("calendar-update", "");
    },
    async createCalendar(name, color) {
      await createCalendar(name, color);
    },
    setCalendarInfo: (id, patch) => setCalendarInfo(id, patch),
    inviteLink: (id) => linkFor(folder(id)),
    async shareWith(id, pubkeys) {
      const target = folder(id);
      const link = await linkFor(target);
      for (const to of pubkeys) {
        const payload: SharePayload = { v: 1, name: target.name, color: target.color, link };
        await sendMail({
          to,
          subject: `${target.name} shared calendar`,
          body: JSON.stringify(payload),
          kind: SHARE_KIND,
        });
      }
      traceCalendar("share sent", { calendar: target.name, recipients: pubkeys.length });
    },
    async stopSharing(id) {
      const share = shareByRoot.get(folder(id).path);
      if (!share) return;
      await stopPublishing(id);
      await leaveShare(share.id);
      await readShares();
      emit("calendar-update", id);
    },
    async leave(id, trash) {
      const target = folder(id);
      const share = shareByRoot.get(target.path);
      if (share) {
        await stopPublishing(id);
        await leaveShare(share.id);
      }
      if (trash) await moveToTrash(target.path);
      await readShares();
      emit("calendar-update", id);
    },
    publishState: () => ({
      fileSharing: fileSharing.get(),
      sharedFolders: sharedFolders.get().length,
      publicFolder: publicFolder(),
    }),
    published(id) {
      const setting = propertyAt(published(), id);
      return setting ? { path: setting.path, shared: publicationIsShared(setting.path) } : null;
    },
    async publish(id, busyOnly, notes) {
      const problem = await publishCalendar(folder(id), { busyOnly, notes });
      emit("calendar-update", id);
      return problem;
    },
    async stopPublishing(id) {
      await stopPublishing(id);
      emit("calendar-update", id);
    },
    async unsubscribe(id) {
      await moveToTrash(folder(id).path);
    },
    async refresh(id) {
      await holdShares([id]);
      await refreshSubscription(id);
    },
    offerLink: (url) => offerShareLink(url),
    async joinLink(url) {
      const result = await joinCalendarLink(url);
      // One that is added and followed shows itself.
      return result === "added" && sharesAreKept() ? "" : joinedText(result);
    },
    async offerFile(path) {
      const match = /^\/Neighbors\/([^/]+)\/.+\.ics$/i.exec(path);
      const from = match?.[1] ?? "";
      if (!from)
        return {
          name: "",
          from,
          problem: "Only a calendar in Neighbors can be subscribed.",
          already: false,
        };
      const parsed = parseCalendar(await readText(path).catch(() => ""));
      if (!parsed)
        return {
          name: "",
          from,
          problem: "That file isn't a calendar Calendar can read.",
          already: false,
        };
      await loadAll();
      return {
        name: shownName(parsed.name) || "Subscribed Calendar",
        from,
        problem: "",
        already: listCalendars().some((item) => item.subscription?.source === path),
      };
    },
    async subscribe(path) {
      const match = /^\/Neighbors\/([^/]+)\/.+\.ics$/i.exec(path);
      if (!match?.[1]) throw new Error("Only a calendar in Neighbors can be subscribed.");
      const text = await readText(path);
      await createSubscription(path, match[1], text);
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    release() {
      books = Math.max(0, books - 1);
      if (books === 0) stop();
    },
  };
  return {
    core,
    start: async () => {
      books++;
      await start();
    },
  };
}

let engine: ReturnType<typeof createDesktopCore> | null = null;

/** The desktop's calendar engine, started for one more book (`release` lets go of it). */
export async function desktopCalendar(): Promise<CalendarCore> {
  engine ??= createDesktopCore();
  await engine.start();
  return engine.core;
}
