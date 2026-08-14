// Calendar — the DOM-free lifecycle (the no-DOM gate). The singleton main
// window (toolbar + rail + view host) is a toolkit view (view.ts) over a small
// DOM driver (calendar-window.ts: mini-month + the classic views/*.js grids);
// the per-open event editor is a utility window (editor-view.ts) over the
// calendar-editor-window.ts form driver. This file owns the store subscription,
// tray, Mail integration, scripting verbs, and the editor save/delete
// orchestration. The store / recurrence / invites / views / tray are the
// shared .js services (imported here, unchanged).

import { toolkitApp, mountToolkitWindow } from "../../gui-app.ts";
import { showWindowGroup, closeWindow } from "../../window-actions.ts";
import { toggleAppVisibility } from "../../app-registry.ts";
import { confirmDialog } from "../../dialog.ts";
import { now } from "../../time.ts";

import {
  loadAll,
  getAllSync,
  onChange,
  watchVfs,
  createEvent,
  updateEvent,
  deleteEvent,
  getEvent,
  type CalendarEventRecord,
} from "./store.ts";
import { installRsvpListener, INVITE_KIND, sendInvite } from "./invites.ts";
import { renderInviteCard } from "./invite-card.ts";
import { ensureTray } from "./tray.ts";
import { startOfMonth, startOfDay } from "./util/date.ts";
import { headerFor, filterByCategories, parseWhen, type ViewName } from "./calendar-model.ts";
import { buildCalendarView, type CalendarViewHandle } from "./view.ts";
import { createCalendarDriver, type CalendarDriver } from "./calendar-window.ts";
import { buildView } from "./views/index.ts";
import type { CalEvent } from "./views/common.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
import { buildCalendarEditorView } from "./editor-view.ts";
import { createEditorDriver, type EditorDriver } from "./calendar-editor-window.ts";

// Mail-renderer registration — module-level so it survives across Calendar
// launches (Calendar registering its invite-card renderer with Mail is a
// once-per-page-load setup, not torn down when the window closes).
let mailIntegrationInstalled = false;
async function installMailIntegration(): Promise<void> {
  if (mailIntegrationInstalled) return;
  mailIntegrationInstalled = true;
  try {
    const { registerPreviewRenderer } = await import("../../mail/preview-renderers.ts");
    registerPreviewRenderer(INVITE_KIND, renderInviteCard);
  } catch (e) {
    console.warn("[calendar] could not register Mail preview renderer:", e);
  }
  try {
    installRsvpListener();
  } catch (e) {
    console.warn("[calendar] RSVP listener install failed:", e);
  }
}

export function create() {
  let view: CalendarViewHandle | undefined;
  let driver: CalendarDriver | undefined;
  let currentViewName: ViewName = "month";
  let focusDate = startOfMonth(now());
  let activeCategories: Set<string> | null = null;
  let storeUnsub: (() => void) | null = null;
  let storeWired = false;
  let editorCounter = 0;

  const app = toolkitApp(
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
    (chrome) => {
      const v = buildCalendarView(chrome, {
        onSelectView: (name) => switchView(name),
        onToday: () => {
          focusDate = startOfMonth(now());
          driver?.setBrowsing(focusDate);
          renderCurrentView();
        },
        onNewEvent: () => void openEditor({ defaultDate: focusDate }),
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
        ensureDriver();
        renderCurrentView();
      },
    },
  );

  function ensureDriver(): void {
    if (driver || !view) return;
    let miniEl: Host | null = null;
    view.withMiniMonthHost((el) => (miniEl = el));
    // `.hostEl()` above fires synchronously, so this is set by now — TS
    // control-flow narrowing doesn't reach across that closure boundary.
    driver = createCalendarDriver(miniEl!, {
      onPickDay: (d) => {
        focusDate = d;
        renderCurrentView();
      },
      getFocus: () => focusDate,
    });
    activeCategories = view.getActiveCategories();
  }

  function wireStoreOnce(): void {
    if (storeWired) return;
    storeWired = true;
    storeUnsub = onChange(() => {
      if (app.isVisible()) renderCurrentView();
      driver?.refreshMini();
    });
    watchVfs();
    void installMailIntegration();
  }

  async function show(): Promise<void> {
    await app.show();
    ensureTray({ onClick: () => toggleAppVisibility("calendar") });
    wireStoreOnce();
    await loadAll();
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
    view?.setActiveView(name);
    renderCurrentView();
  }

  function renderCurrentView(): void {
    if (!driver || !view) return;
    view.setTitle(headerFor(currentViewName, focusDate));
    const events = filterByCategories(getAllSync(), activeCategories) as CalEvent[];
    const widget = buildView(currentViewName, {
      focusDate,
      events,
      onCreate: (d: Date) => void openEditor({ defaultDate: d }),
      // The views only ever render store-backed events (or recurrence
      // instances spread from one), so `e` always carries a real id — same
      // cast as the `getAllSync() as CalEvent[]` above, at the other side of
      // the store/view boundary.
      onEdit: (e: CalEvent) => void openEditor({ event: e as CalendarEventRecord }),
    });
    view.setViewContent(widget);
  }

  // ── event editor (a utility window per open) ─────────────────────────────
  async function openEditor(opts: {
    event?: CalendarEventRecord;
    defaultDate?: Date;
  }): Promise<void> {
    const { event, defaultDate } = opts || {};
    const isNew = !event;
    // An expanded instance resolves back to its parent series for editing.
    const parent: CalendarEventRecord | null = event
      ? getEvent(event.parentId || event.id) || event
      : null;
    const seed: CalendarEventRecord | NewEventSeed = parent || newEventSeed(defaultDate);
    const isRecurring = !!seed.recur;
    const instanceOriginalStart = event?.originalStart;

    const winTitle = "calendar-editor:" + ++editorCounter + ":" + (seed.id || "new");
    const { win, value } = await mountToolkitWindow(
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
      (chrome) =>
        buildCalendarEditorView(chrome, {
          isNew,
          onSave: () => void doSave(),
          onCancel: () => closeWindow(win),
          onDelete: () => void doDelete(),
        }),
    );
    const evh = value;
    let editorDriver: EditorDriver | undefined;
    evh?.withFormHost((el) => {
      editorDriver = createEditorDriver(el, seed);
    });

    showWindowGroup(win);
    setTimeout(() => editorDriver?.focusTitle(), 50);

    async function doSave(): Promise<void> {
      if (!editorDriver) return;
      try {
        const data = editorDriver.collect();
        // Condition on `parent` (not `isNew`) so TS narrows it non-null in
        // the update branch — the two are equivalent by construction above
        // (parent is null exactly when there was no `event` to seed from).
        const saved = parent
          ? await updateEvent(parent.id, data as Partial<CalendarEventRecord>)
          : await createEvent(
              data as Partial<CalendarEventRecord> & Pick<CalendarEventRecord, "dtStart" | "dtEnd">,
            );
        const inviteList = editorDriver.getInvites();
        if (inviteList.length > 0) {
          sendInvite(saved, inviteList).catch((e: unknown) =>
            console.error("[calendar] sendInvite failed:", e),
          );
        }
        closeWindow(win);
      } catch (err) {
        console.error("[calendar] save event failed:", err);
      }
    }

    async function doDelete(): Promise<void> {
      if (!parent) {
        closeWindow(win);
        return;
      }
      await handleDelete(parent, isRecurring, instanceOriginalStart, win);
    }
  }

  async function handleDelete(
    parent: CalendarEventRecord,
    isRecurring: boolean,
    instanceOriginalStart: number | undefined,
    win: unknown,
  ): Promise<void> {
    try {
      if (isRecurring && instanceOriginalStart != null) {
        const choice = await confirmDialog(
          "Delete only this occurrence? OK deletes this one; Cancel will then ask about the entire series.",
          { title: "Delete event", okLabel: "Only this", cancelLabel: "Cancel" },
        );
        if (!choice) {
          const all = await confirmDialog("Delete the ENTIRE series instead?", {
            title: "Delete series",
            okLabel: "Delete series",
            cancelLabel: "Cancel",
          });
          if (!all) return;
          await deleteEvent(parent.id);
        } else {
          const nextEx = Array.isArray(parent.exdates) ? [...parent.exdates] : [];
          if (!nextEx.includes(instanceOriginalStart)) nextEx.push(instanceOriginalStart);
          await updateEvent(parent.id, { exdates: nextEx });
        }
      } else {
        await deleteEvent(parent.id);
      }
      closeWindow(win);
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
    return getAllSync()
      .filter((e) => e.dtStart < to && (e.dtEnd ?? e.dtStart) > from)
      .sort((a, b) => a.dtStart - b.dtStart)
      .map((e) => ({
        id: e.id,
        title: e.title || "",
        start: iso(e.dtStart),
        end: iso(e.dtEnd ?? e.dtStart),
        allDay: !!e.allDay,
        location: e.location || "",
        category: e.category || "other",
      }));
  }

  function onQuit(): void {
    try {
      storeUnsub?.();
    } catch {
      /* ignore */
    }
    storeUnsub = null;
    app.onQuit();
  }

  return { show, hide, isVisible, onQuit, addEvent, eventsBetween };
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
  const base = defaultDate ? startOfDay(defaultDate) : startOfDay(now());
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
