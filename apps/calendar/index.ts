// Calendar — the DOM-free lifecycle. The singleton main window, mini-month,
// active calendar view, and per-open event editor are all toolkit widgets.
// This file owns the store subscription,
// tray, Mail integration, scripting verbs, and the editor save/delete
// orchestration. The store / recurrence / invites / views / tray are the
// shared .js services (imported here, unchanged).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup, closeWindow } from "../../sdk/system/windows.ts";
import { toggleAppVisibility, openApp } from "../../sdk/system/apps.ts";
import { Buzz } from "../../sdk/system/scripting/clients.ts";
import { alertDialog, confirmDialog, customDialog } from "../../sdk/system/dialog.ts";
import { Box, Button, Text } from "../../sdk/gui/toolkit.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";
import { subscribeSyncStatus } from "../../sdk/system/sync/watch.ts";
import { now } from "../../sdk/std/time.ts";
import { publicIdentity } from "../../sdk/system/identity.ts";
import {
  list as listFiles,
  readText,
  watch as watchFiles,
  type FileWatch,
} from "../../sdk/system/files.ts";
import { fileSharing, sharedFolders } from "../../sdk/system/sharing.ts";
import { mountVolume, unmountVolume } from "../../sdk/system/neighbors.ts";

import {
  loadAll,
  getAllSync,
  getOwnEventsSync,
  onChange,
  watchVfs,
  createEvent,
  updateEvent,
  deleteEvent,
  getEvent,
  newId,
  listCalendars,
  moveEventToCalendar,
  resolveConflict,
  createSubscription,
  refreshSubscription,
  type CalendarEventRecord,
  type Attendee,
} from "./store.ts";
import {
  installInviteListener,
  INVITE_KIND,
  UPDATE_KIND,
  CANCEL_KIND,
  COUNTER_KIND,
  RSVP_KIND,
  sendInvite,
  sendUpdate,
  sendCancel,
  sendCancelTo,
  sendCounter,
  respondToHeldEvent,
} from "./invites.ts";
import { renderInviteCard, renderCalendarNotice } from "./invite-card.ts";
import { renderShareCard } from "./share-card.ts";
import { SHARE_KIND } from "./calendar-share.ts";
import { joinCalendarLink } from "./sharing.ts";
import { filterByCalendars, reconcileHiddenCalendars, serializeEvent } from "./calendars.ts";
import { parseConflictName } from "./conflicts.ts";
import { calendarMenu, newCalendar, shareCalendar } from "./calendar-actions.ts";
import { sharedContentChanged } from "./invite-protocol.ts";
import { createCalendarTray } from "./tray.ts";
import { meetingPhase, newPassword, roomNameFor, type BuzzMeeting } from "./meeting.ts";
import { traceCalendar } from "./debug.ts";
import { startOfMonth, startOfDay, addDays } from "./util/date.ts";
import { headerFor, filterByCategories, parseWhen, type ViewName } from "./calendar-model.ts";
import { buildCalendarView, type CalendarViewHandle } from "./view.ts";
import { createCalendarDriver, type CalendarDriver } from "./calendar-window.ts";
import { buildView } from "./views/index.ts";
import type { CalEvent } from "./views/common.ts";
import { buildCalendarEditorView, type CalendarEditorViewHandle } from "./editor-view.ts";
import { createEditorDriver } from "./calendar-editor-window.ts";
import { createFreeBusy } from "./free-busy.ts";
import { parseCalendar } from "./ics.ts";
import { published, publicationIsShared, republishAll } from "./publishing.ts";
import { reportCalendarAction } from "./publication-guards.ts";
import { settleSubscriptionRefresh } from "./subscription-refresh-guards.ts";
import { buildFindTimeView } from "./find-a-time-view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { propertyAt } from "../../sdk/std/record.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error" | "warn"> & {
  error(...args: unknown[]): unknown;
  warn(...args: unknown[]): unknown;
};

function observeCalendarOperation(completion: Promise<unknown>, label: string): void {
  void completion.catch(async (error: unknown) => {
    try {
      await Promise.resolve(console.error(label, error));
    } catch {
      // A diagnostic failure must not become another detached rejection.
    }
  });
}

// Mail can load these renderers before Calendar's window ever opens. Keep
// registration separate from the inbox listener, which belongs to the launch.
let mailPreviewsInstall: Promise<void> | null = null;
function registerMailPreviews(): Promise<void> {
  if (!mailPreviewsInstall) {
    mailPreviewsInstall = import("../../sdk/system/mail/previews.ts")
      .then(({ registerPreviewRenderer }) => {
        registerPreviewRenderer(INVITE_KIND, renderInviteCard);
        registerPreviewRenderer(SHARE_KIND, renderShareCard);
        for (const kind of [UPDATE_KIND, CANCEL_KIND, COUNTER_KIND, RSVP_KIND])
          registerPreviewRenderer(kind, (envelope) => renderCalendarNotice(kind, envelope));
      })
      .catch((error: unknown) => {
        mailPreviewsInstall = null;
        throw error;
      });
  }
  return mailPreviewsInstall;
}

export function create(context: AppFactoryContext) {
  const mobile = isMobile();
  let view: CalendarViewHandle | undefined;
  let currentViewName: ViewName = mobile ? "day" : "month";
  let focusDate = mobile ? startOfDay(new Date(now())) : startOfMonth(new Date(now()));
  const driver: CalendarDriver = createCalendarDriver({
    onPickDay: (date) => {
      focusDate = date;
      renderCurrentView();
    },
    getFocus: () => focusDate,
  });
  let activeCategories: Set<string> | null = null;
  const initialHidden = getAppValue("calendar", "hiddenCalendars");
  let hiddenCalendars = new Set<string>(
    Array.isArray(initialHidden)
      ? initialHidden.filter((id): id is string => typeof id === "string")
      : [],
  );
  let storeUnsub: (() => void) | null = null;
  let sharedUnsub: (() => void) | null = null;
  let fileSharingUnsub: (() => void) | null = null;
  let republishTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  const sourceWatches = new Map<string, FileWatch>();
  // The Neighbors shares Calendar holds mounted for its subscriptions. A
  // share has to be mounted to be read; Calendar mounts each one, under its
  // own name, when you open Calendar or choose Refresh, and lets go when it
  // quits. The 15-minute check also tries a subscription whose share it has
  // not reached yet this run (a neighbor not online when Calendar opened);
  // once reached, it reads only what is still mounted, so an Eject is never
  // undone behind your back: that holds until you open Calendar or Refresh.
  const heldShares = new Set<string>();
  const reached = new Set<string>();
  let syncUnsub: (() => void) | null = null;
  const syncingPaths = new Set<string>();
  let storeWired = false;
  let editorCounter = 0;
  const tray = createCalendarTray({
    onClick: () => {
      observeCalendarOperation(
        toggleAppVisibility("calendar"),
        "[calendar] tray activation failed:",
      );
    },
    openRoom: (event) => {
      observeCalendarOperation(openMeetingRoom(event), "[calendar] meeting room failed:");
    },
  });

  async function openMeetingRoom(
    event: Pick<CalendarEventRecord, "meeting" | "title" | "dtStart" | "dtEnd">,
  ): Promise<void> {
    const meeting = event.meeting;
    if (!meeting) return;
    const minutes = meetingPhase(event, now()) === "over";
    traceCalendar("openRoom requested", meeting.room, minutes ? "minutes" : "join");
    try {
      await Buzz.openRoom({
        slug: meeting.room,
        password: meeting.password,
        topic: event.title || "(untitled event)",
      });
    } catch (error) {
      console.error("[calendar] could not open meeting room:", error);
      await alertDialog("Could not open the Buzz room.", { title: "Meeting room" });
    }
  }
  // Shared-folder events must never enter free/busy or the correspondent audience.
  const ownEvents = () => getOwnEventsSync();
  const freeBusy = createFreeBusy({ getEvents: ownEvents });

  const app = toolkitApp(
    context,
    {
      app: "calendar",
      title: "Calendar",
      label: "Calendar",
      singleton: true,
      minimized: true,
      // Tray-resident: × hides so reminders keep firing in the background.
      hideOnClose: true,
      width: 820,
      height: 540,
      minWidth: 640,
      minHeight: 420,
    },
    (window) => {
      const stepPeriod = (delta: number) => {
        if (currentViewName === "month") {
          focusDate = new Date(focusDate.getFullYear(), focusDate.getMonth() + delta, 1);
        } else if (currentViewName === "day") {
          focusDate = addDays(focusDate, delta);
        } else {
          focusDate = addDays(focusDate, delta * 7);
        }
        driver.setBrowsing(focusDate);
        renderCurrentView();
      };
      const v = buildCalendarView(window, {
        miniMonth: driver.root,
        onSelectView: (name) => {
          switchView(name);
        },
        onToday: () => {
          focusDate = mobile ? startOfDay(new Date(now())) : startOfMonth(new Date(now()));
          driver.setBrowsing(focusDate);
          renderCurrentView();
        },
        onPrev: () => {
          stepPeriod(-1);
        },
        onNext: () => {
          stepPeriod(1);
        },
        onNewEvent: () => openEditor({ defaultDate: focusDate }),
        onNewCalendar: () =>
          newCalendar().catch((error: unknown) =>
            console.error("[calendar] new calendar failed:", error),
          ),
        onShareCalendar: (id) =>
          shareCalendar(id).catch((error: unknown) =>
            console.error("[calendar] share failed:", error),
          ),
        onCalendarMenu: (id, x, y) => {
          observeCalendarOperation(
            calendarMenu(id, x, y, updateSidebar, async (subscription) => {
              await holdShares([subscription]);
              await refreshSubscription(subscription);
            }),
            "[calendar] calendar menu failed:",
          );
        },
        onCalendarVisibility: (id, visible) => {
          if (visible) hiddenCalendars.delete(id);
          else hiddenCalendars.add(id);
          hiddenCalendars = new Set(hiddenCalendars);
          setAppValue("calendar", "hiddenCalendars", [...hiddenCalendars]);
          updateSidebar();
          renderCurrentView();
        },
        onFilterChange: (set) => {
          activeCategories = set;
          renderCurrentView();
        },
      });
      view = v;
      return v;
    },
    {
      onShow: () => {
        renderCurrentView();
      },
      onQuit: (calendarView) => {
        calendarView.dispose();
      },
    },
  );

  function wireStoreOnce(): void {
    if (storeWired) return;
    storeWired = true;
    storeUnsub = onChange(() => {
      updateSidebar();
      if (app.isVisible()) renderCurrentView();
      driver.refreshMini();
      if (republishTimer) clearTimeout(republishTimer);
      republishTimer = setTimeout(() => void republishAll(listCalendars()), 2000);
    });
    sharedUnsub = sharedFolders.on(updateSidebar);
    fileSharingUnsub = fileSharing.on(updateSidebar);
    refreshTimer = setInterval(() => {
      observeCalendarOperation(
        holdShares(
          listCalendars()
            .filter((folder) => folder.subscription && !reached.has(folder.id))
            .map((folder) => folder.id),
        ).then(() => refreshSubscriptions()),
        "[calendar] refresh poll failed:",
      );
    }, 15 * 60_000);
    syncUnsub = subscribeSyncStatus((path, state) => {
      if (state === "syncing-up" || state === "syncing-down") syncingPaths.add(path);
      else syncingPaths.delete(path);
      updateSidebar();
    });
    watchVfs();
    freeBusy.start();
    void registerMailPreviews().catch(() =>
      console.warn("[calendar] could not register Mail preview renderers"),
    );
    try {
      installInviteListener();
    } catch {
      console.warn("[calendar] RSVP listener install failed");
    }
  }

  async function show(): Promise<void> {
    await app.show();
    tray.ensure();
    await loadAll();
    wireStoreOnce();
    await republishAll(listCalendars());
    observeCalendarOperation(
      holdShares().then(() => refreshSubscriptions()),
      "[calendar] refresh show failed:",
    );
    updateSidebar();
    renderCurrentView();
  }

  function hide(): void {
    app.hide();
  }

  function isVisible(): boolean {
    return app.isVisible();
  }

  function switchView(name: ViewName): void {
    currentViewName = name;
    view?.handle.setActiveView(name);
    renderCurrentView();
  }

  function updateSidebar(): void {
    const settings = published();
    const folders = listCalendars().map((folder) => {
      const setting = propertyAt(settings, folder.id);
      return {
        ...folder,
        ...(setting
          ? {
              publishedPath: setting.path,
              publishedShared: publicationIsShared(setting.path),
            }
          : {}),
      };
    });
    const reconciled = reconcileHiddenCalendars(hiddenCalendars, folders);
    if ([...reconciled].some((id) => !hiddenCalendars.has(id))) {
      hiddenCalendars = reconciled;
      setAppValue("calendar", "hiddenCalendars", [...hiddenCalendars]);
    }
    view?.handle.setCalendars(
      folders,
      hiddenCalendars,
      new Set(
        folders
          .filter(
            (folder) =>
              folder.id !== "mine" &&
              [...syncingPaths].some(
                (path) => path === folder.path || path.startsWith(folder.path + "/"),
              ),
          )
          .map((folder) => folder.path),
      ),
    );
  }

  function traceRefreshFailure(id: string, error: unknown): void {
    traceCalendar("subscription refresh failed", { calendar: id, cause: String(error) });
  }

  // Mounts the shares the given subscriptions (all, by default) read from,
  // held for Calendar. YoreNet asks no sign-in, so nothing prompts; a share
  // that cannot be mounted just stays unread (the refresh says so).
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
          /* polling covers hosts that are currently offline */
        }
      }
      await settleSubscriptionRefresh(
        folder.id,
        () => refreshSubscription(folder.id),
        traceRefreshFailure,
      );
    }
  }

  function renderCurrentView(): void {
    if (!view) return;
    view.handle.setTitle(headerFor(currentViewName, focusDate));
    const events = filterByCalendars(
      filterByCategories(getAllSync(), activeCategories),
      hiddenCalendars,
    ) as CalEvent[];
    const widget = buildView(currentViewName, {
      focusDate,
      events,
      onCreate: (d: Date) => openEditor({ defaultDate: d }),
      // The views only ever render store-backed events (or recurrence
      // instances spread from one), so `e` always carries a real id — same
      // cast as the `getAllSync() as CalEvent[]` above, at the other side of
      // the store/view boundary.
      onEdit: (e: CalEvent) => openEditor({ event: e as CalendarEventRecord }),
    });
    view.handle.setViewContent(widget);
  }

  // ── event editor (a utility window per open) ─────────────────────────────
  async function openEditor(
    opts?: {
      event?: CalendarEventRecord;
      defaultDate?: Date;
    } | null,
  ): Promise<void> {
    const { event, defaultDate } = opts || {};
    const isNew = !event;
    // An expanded instance resolves back to its parent series for editing.
    const parent: CalendarEventRecord | null = event
      ? getEvent(event.parentId || event.id) || event
      : null;
    const seed: CalendarEventRecord | NewEventSeed = parent || newEventSeed(defaultDate);
    const isRecurring = !!seed.recur;
    const instanceOriginalStart = event?.originalStart;
    const identity = await publicIdentity();
    const attendeeCopy = !!parent?.organizer && parent.organizer !== identity.pubkey;
    const subscribed = !!parent?.readOnly;
    let findTimeWin: Window | null = null;
    let findTimePromise: Promise<void> | null = null;
    let editorClosed = false;
    const isEditorClosed = () => editorClosed;
    const editorDriver = createEditorDriver(seed, {
      attendeeCopy,
      readOnly: subscribed,
      calendars: subscribed
        ? listCalendars()
        : listCalendars().filter((folder) => !folder.subscription),
      me: identity.pubkey,
      onOpenRoom: () =>
        openMeetingRoom({
          meeting: parent?.meeting || null,
          title: parent?.title || "",
          dtStart: event?.dtStart ?? parent?.dtStart ?? 0,
          dtEnd: event?.dtEnd ?? parent?.dtEnd ?? 0,
        }),
      roomTime: event || parent || undefined,
      onFindTime: () =>
        openFindTime().catch((error: unknown) =>
          console.error("[calendar] Find a Time failed:", error),
        ),
    });

    const winTitle = "calendar-editor:" + String(++editorCounter) + ":" + (seed.id || "new");
    const { win, value: editorView } = await mountToolkitWindow(
      {
        app: "calendar",
        title: winTitle,
        label: isNew ? "NEW EVENT" : "EDIT EVENT",
        utility: true,
        minimized: true,
        noMaximize: true,
        minWidth: 460,
        minHeight: 420,
        isolated: true,
        width: 520,
        height: 620,
      },
      (window): CalendarEditorViewHandle =>
        buildCalendarEditorView(window, {
          form: editorDriver.root,
          isNew,
          attendeeCopy,
          readOnly: subscribed
            ? {
                name:
                  listCalendars().find((folder) => folder.id === parent.calendarId)?.name ||
                  "Calendar",
                host:
                  listCalendars().find((folder) => folder.id === parent.calendarId)?.subscription
                    ?.host || "neighbor",
                fetchedAt:
                  listCalendars().find((folder) => folder.id === parent.calendarId)?.subscription
                    ?.fetchedAt || 0,
              }
            : undefined,
          conflict: !!parent?.conflict,
          onChoose: () => {
            if (parent) return chooseConflict(parent, win);
            return;
          },
          onSave: () => doSave(),
          onCancel: () => closeWindow(win),
          onDelete: () => doDelete(),
          onRsvp: (status) => {
            if (!parent) return;
            return respondToHeldEvent(parent, status)
              .then(() => closeWindow(win))
              .catch((error: unknown) => console.error("[calendar] RSVP failed:", error));
          },
        }),
    );
    win.onUnload(() => {
      editorClosed = true;
      if (findTimeWin) {
        const retirement = environmentOf(win).retirement;
        retirement.own(closeWindow(findTimeWin));
      }
      editorDriver.dispose();
      editorView?.dispose();
    });
    showWindowGroup(win);
    if (!attendeeCopy)
      setTimeout(() => {
        editorDriver.focusTitle();
      }, 50);

    function openFindTime(): Promise<void> {
      if (findTimeWin) {
        showWindowGroup(findTimeWin);
        return Promise.resolve();
      }
      if (findTimePromise) return findTimePromise;
      const building = (async () => {
        const { win: fatWin, value } = await mountToolkitWindow(
          {
            app: "calendar",
            title: `${winTitle}:find-time`,
            label: "FIND A TIME",
            utility: true,
            minimized: true,
            noMaximize: true,
            isolated: true,
            width: 640,
            height: 340,
            minWidth: 560,
            minHeight: 280,
          },
          (window) =>
            buildFindTimeView(window, {
              editor: editorDriver,
              me: { pubkey: identity.pubkey, name: identity.screenName || "Me" },
              getEvents: ownEvents,
              ask: freeBusy.ask,
            }),
        );
        findTimeWin = fatWin;
        fatWin.onUnload(() => {
          findTimeWin = null;
          value?.dispose();
        });
        if (isEditorClosed()) await closeWindow(fatWin);
        else showWindowGroup(fatWin);
      })();
      findTimePromise = building.finally(() => {
        findTimePromise = null;
      });
      return findTimePromise;
    }

    async function doSave(): Promise<void> {
      if (subscribed) return;
      try {
        const data = editorDriver.collect();
        if (attendeeCopy) {
          const proposed = editorDriver.proposedTime();
          if (proposed) {
            const confirmed = await confirmDialog("Propose a new time to the organizer?", {
              parent: win,
              title: "Propose new time",
              okLabel: "Propose",
              cancelLabel: "Cancel",
            });
            if (!confirmed) return;
            await sendCounter(parent, proposed.dtStart, proposed.dtEnd);
          }
          await updateEvent(parent.id, {
            privateNote: editorDriver.privateNote(),
            showTitleToBuddies: editorDriver.showTitleToBuddies(),
          });
          await closeWindow(win);
          return;
        }
        // A reply can arrive while the editor is open. Keep the latest RSVP
        // when the organizer saves an otherwise older form snapshot.
        const latest = parent ? getEvent(parent.id) || parent : null;
        const destinationValue: unknown = data.calendarId || "mine";
        const destination = String(destinationValue);
        if (latest && destination !== (latest.calendarId || "mine")) {
          if (latest.conflict) {
            await alertDialog("Choose an event version before moving it to another calendar.", {
              parent: win,
              title: "Resolve changes first",
            });
            return;
          }
          if (latest.attendees?.length) {
            await alertDialog("Events with invitees stay in My Calendar.", {
              parent: win,
              title: "Cannot move event",
            });
            return;
          }
          if (latest.calendarId !== "mine") {
            const source =
              listCalendars().find((item) => item.id === latest.calendarId)?.name ||
              "the shared calendar";
            const ok = await confirmDialog(
              `Move “${latest.title || "(untitled)"}” to ${listCalendars().find((item) => item.id === destination)?.name || "My Calendar"}? It will disappear from ${source} for everyone.`,
              { parent: win, title: "Move event", okLabel: "Move" },
            );
            if (!ok) return;
          }
        }
        if (destination !== "mine") {
          data.attendees = [];
          data.organizer = "";
          data.organizerName = "";
        }
        if (latest) {
          data.attendees = (data.attendees as Attendee[]).map((attendee) => {
            const current = latest.attendees?.find((a) => a.pubkey === attendee.pubkey);
            return current ? { ...attendee, rsvp: current.rsvp } : attendee;
          });
        }
        if (data.meeting === "buzz-room") {
          const id = latest?.id || newId();
          data.id = id;
          if (latest?.meeting) data.meeting = latest.meeting;
          else {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            data.meeting = {
              kind: "buzz-room",
              room: roomNameFor(id),
              password: newPassword(bytes),
            } satisfies BuzzMeeting;
          }
        }
        const saved = latest
          ? await updateEvent(latest.id, data as Partial<CalendarEventRecord>)
          : await createEvent(
              data as Partial<CalendarEventRecord> & Pick<CalendarEventRecord, "dtStart" | "dtEnd">,
              { calendarId: destination },
            );
        if (latest && destination !== (latest.calendarId || "mine"))
          await moveEventToCalendar(latest.id, destination);
        const inviteList = destination === "mine" ? editorDriver.getInvites() : [];
        if (inviteList.length > 0) await sendInvite(saved, inviteList);
        if (latest && destination === "mine") {
          if (!saved)
            throw new TypeError(
              "The saved calendar event was removed before invitations could be reconciled",
            );
          const remaining = new Set((saved.attendees || []).map((a) => a.pubkey));
          const removed = (latest.attendees || []).filter(
            (a) => !remaining.has(a.pubkey) && a.rsvp !== "declined",
          );
          if (removed.length) await sendCancelTo(latest, removed, saved.sequence ?? 0);
          if (sharedContentChanged(latest, saved))
            await sendUpdate(
              saved,
              inviteList.map((a) => a.pubkey),
              latest,
            );
        }
        await closeWindow(win);
      } catch (err) {
        console.error("[calendar] save event failed:", err);
      }
    }

    async function doDelete(): Promise<void> {
      if (subscribed) return;
      if (!parent) {
        await closeWindow(win);
        return;
      }
      await handleDelete(parent, isRecurring, instanceOriginalStart, win);
    }
  }

  async function chooseConflict(event: CalendarEventRecord, win: Window): Promise<void> {
    const versions = event.conflict?.versions;
    if (!versions?.length) return;
    let dialog: ReturnType<typeof customDialog>;
    let resolved = false;
    const wasResolved = () => resolved;
    const body = new Box().flexCol().gap(10).minW(420);
    const displayed = new Set<string>();
    for (const version of versions) {
      const contents = serializeEvent(version.event);
      if (displayed.has(contents)) continue;
      displayed.add(contents);
      const name = parseConflictName(version.path.split("/").pop() || "");
      const when = new Date(version.event.updatedAt ?? version.event.createdAt ?? 0);
      const firstNoteLine = version.event.notes?.split("\n")[0];
      const details = new Box()
        .flexCol()
        .gap(2)
        .w(280)
        .flexNone()
        .children([
          new Text(version.event.title || "(untitled)").weight(700),
          new Text(new Date(version.event.dtStart).toLocaleString()).size(12),
          ...(version.event.location ? [new Text(version.event.location).size(12)] : []),
          ...(firstNoteLine ? [new Text(firstNoteLine).size(12)] : []),
          new Text(`Saved ${when.toLocaleString()} · ${name ? "Saved version" : "Original file"}`)
            .size(11)
            .preWrap(),
        ]);
      body.child(
        new Box()
          .flexRow()
          .items("start")
          .gap(8)
          .children([
            details,
            new Button("Keep This One").onClick(() => {
              return resolveConflict(event.id, version.path).then(() => {
                resolved = true;
                dialog.dismiss();
              });
            }),
          ]),
      );
    }
    dialog = customDialog({
      owner: win,
      title: "Choose event version",
      body,
      okLabel: "Close",
      cancelLabel: "Cancel",
    });
    await dialog.result();
    if (wasResolved()) await closeWindow(win);
  }

  async function handleDelete(
    parent: CalendarEventRecord,
    isRecurring: boolean,
    instanceOriginalStart: number | undefined,
    win: Window,
  ): Promise<void> {
    // Deleting an event is a question about THIS calendar window — a sheet.
    try {
      parent = getEvent(parent.id) || parent;
      if (isRecurring && instanceOriginalStart != null) {
        const choice = await confirmDialog(
          "Delete only this occurrence? OK deletes this one; Cancel will then ask about the entire series.",
          { parent: win, title: "Delete event", okLabel: "Only this", cancelLabel: "Cancel" },
        );
        if (!choice) {
          const all = await confirmDialog("Delete the ENTIRE series instead?", {
            parent: win,
            title: "Delete series",
            okLabel: "Delete series",
            cancelLabel: "Cancel",
          });
          if (!all) return;
          await sendCancel(parent);
          await deleteEvent(parent.id);
        } else {
          const nextEx = Array.isArray(parent.exdates) ? [...parent.exdates] : [];
          if (!nextEx.includes(instanceOriginalStart)) nextEx.push(instanceOriginalStart);
          const updated = await updateEvent(parent.id, { exdates: nextEx });
          if (!updated)
            throw new TypeError("The recurring event was removed while its exception was saved");
          if ((updated.sequence ?? 0) > (parent.sequence ?? 0))
            await sendUpdate(updated, [], parent);
        }
      } else {
        await sendCancel(parent);
        await deleteEvent(parent.id);
      }
      await closeWindow(win);
    } catch (err) {
      console.error("[calendar] delete event failed:", err);
    }
  }

  // ── scripting verbs (manifest `verbs:`) ──────────────────────────────────
  // Argument shapes mirror manifest.js's `verbs.addEvent.args` /
  // `verbs.eventsBetween.args` declarations.
  async function addEvent(args: {
    title: string;
    start: string;
    end?: string;
    allDay?: boolean;
    location?: string;
    notes?: string;
    category?: string;
  }): Promise<string> {
    await loadAll();
    const dtStart = parseWhen(args.start, "start");
    const dtEnd = args.end != null ? parseWhen(args.end, "end") : dtStart + 60 * 60 * 1000;
    const event = await createEvent({
      title: args.title,
      location: args.location || "",
      notes: args.notes || "",
      category: args.category || "personal",
      allDay: !!args.allDay,
      dtStart,
      dtEnd,
      recur: null,
      exdates: [],
      overrides: {},
    });
    if (!event)
      throw new TypeError("The new calendar event was removed before its ID could be returned");
    return event.id;
  }

  async function eventsBetween(args: { from: string; to: string }): Promise<
    Array<{
      id: string;
      title: string;
      start: string;
      end: string;
      allDay: boolean;
      location: string;
      category: string;
    }>
  > {
    await loadAll();
    const from = parseWhen(args.from, "from");
    const to = parseWhen(args.to, "to");
    const iso = (ms: number) => new Date(ms).toISOString();
    const endOf = (event: { dtStart: number; dtEnd?: number }) => event.dtEnd ?? event.dtStart;
    return getAllSync()
      .filter((e) => e.dtStart < to && endOf(e) > from)
      .sort((a, b) => a.dtStart - b.dtStart)
      .map((e) => ({
        id: e.id,
        title: e.title || "",
        start: iso(e.dtStart),
        end: iso(endOf(e)),
        allDay: !!e.allDay,
        location: e.location || "",
        category: e.category || "other",
      }));
  }

  function onQuit(): void | Promise<void> {
    freeBusy.stop();
    try {
      storeUnsub?.();
    } catch {
      /* ignore */
    }
    storeUnsub = null;
    sharedUnsub?.();
    fileSharingUnsub?.();
    if (republishTimer) clearTimeout(republishTimer);
    if (refreshTimer) clearInterval(refreshTimer);
    for (const watch of sourceWatches.values()) watch.cancel();
    sourceWatches.clear();
    const releaseShares = Promise.all(
      [...heldShares].map((path) => unmountVolume(path, { holder: "calendar" })),
    );
    heldShares.clear();
    syncUnsub?.();
    tray.dispose();
    const quit = app.onQuit();
    return Promise.all([releaseShares, quit]).then(() => {});
  }

  async function openUrl(url: string): Promise<boolean> {
    const result = await joinCalendarLink(url);
    if (result === "added" || result === "already-here") await show();
    return result !== "cancelled";
  }

  return {
    show,
    hide,
    isVisible,
    onQuit,
    addEvent,
    eventsBetween,
    openUrl,
    registerMailPreviews,
    runFileAction,
  };
}

export async function runFileAction(id: string, ctx: { entry: unknown }): Promise<void> {
  if (id !== "subscribe") return;
  await reportCalendarAction(
    async () => {
      const path = (ctx.entry as { path?: string } | null)?.path || "";
      const match = /^\/Neighbors\/([^/]+)\/.+\.ics$/i.exec(path);
      if (!match) {
        await alertDialog("Only a calendar in Neighbors can be subscribed.");
        return;
      }
      const sourceName = match[1];
      if (!sourceName) {
        await alertDialog("The calendar's Neighbors source could not be determined.");
        return;
      }
      const text = await readText(path).catch(() => "");
      const parsed = parseCalendar(text);
      if (!parsed) {
        await alertDialog("That file isn't a calendar Calendar can read.");
        return;
      }
      await loadAll();
      if (listCalendars().some((folder) => folder.subscription?.source === path)) {
        await openApp("calendar");
        return;
      }
      const ok = await confirmDialog(
        `Subscribe to “${parsed.name}” from ${sourceName}? It stays read-only and updates when ${sourceName} changes it.`,
        { title: "Subscribe in Calendar", okLabel: "Subscribe" },
      );
      if (!ok) return;
      await createSubscription(path, sourceName, text);
      await openApp("calendar");
    },
    (message) => alertDialog(`Calendar could not subscribe: ${message}`),
  );
}

// The seed handed to the editor for a brand-new (unsaved) event — same
// shape as CalendarEventRecord minus a real `id` (none assigned yet).
interface NewEventSeed {
  id: null;
  title: string;
  location: string;
  notes: string;
  category: string;
  allDay: boolean;
  dtStart: number;
  dtEnd: number;
  recur: null;
  exdates: number[];
  overrides: Record<string, unknown>;
}

function newEventSeed(defaultDate?: Date): NewEventSeed {
  const base = defaultDate ? startOfDay(defaultDate) : startOfDay(new Date(now()));
  const start = new Date(base);
  start.setHours(9, 0, 0, 0);
  const end = new Date(start);
  end.setHours(10, 0, 0, 0);
  return {
    id: null,
    title: "",
    location: "",
    notes: "",
    category: "personal",
    allDay: false,
    dtStart: start.getTime(),
    dtEnd: end.getTime(),
    recur: null,
    exdates: [],
    overrides: {},
  };
}
