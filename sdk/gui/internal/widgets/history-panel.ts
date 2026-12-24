// HistoryPanel — the shared history of a document, in two tiers.
//
// NOW is the editing session's own undo history, Photoshop-style: the state
// it started from ("Open"), then every step — the applied ones up to the
// current position, the undone ones dimmed after it. Picking a step jumps
// there.
//
// SAVED is the file's version history: its named versions pinned on top
// (the ones someone labelled, like a floppy), then one group per session —
// an app's time with the file, "Wrench · Tue 11:05 AM–12:30 PM · 14 saves"
// — newest first, each collapsed to where it started and where it ended
// (and any named version in between) until expanded, then versions older
// than sessions. Picking a version previews it under the lists, with
// Revert and Name…; picking a session offers Revert to Start and Show All.
//
// Values in, requests out. The panel renders a `HistoryTimeline` and the
// saved groups the program chose; a click (or an arrow key) reports the
// position to jump to or the version or session to show, and the buttons
// report what to revert or name. It never undoes, restores or names
// anything itself — the program applies the request and pushes the new
// values back. `sdk/system/documents/internal/document-history.ts` wires it
// to a document window; every document app gets it from there.

import {
  HISTORY_START_LABEL,
  UNLABELED_HISTORY_STEP,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "../history-timeline.ts";
import { computed, effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Notice } from "./notice.ts";
import { type ListViewItem, ListView } from "./list-view.ts";
import { Widget, foregroundColor } from "./widget.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

/** One saved version, as the panel lists it. */
export interface HistoryPanelVersion {
  readonly id: number;
  /** The row's text: its name, or when it was saved. */
  readonly label: string;
  /** Dim text after the label ("2:14 PM", "start"). */
  readonly detail?: string;
  /** The row's glyph (default: a save glyph). */
  readonly icon?: string;
}

/** One session — an app's time with the file — as the panel lists it. */
export interface HistoryPanelSession {
  readonly id: string;
  /** The app's name. */
  readonly label: string;
  /** "Tue 11:05 AM–12:30 PM · 14 saves". */
  readonly detail: string;
  /** The app's glyph. */
  readonly icon?: string;
  /** Every version of the session, oldest first (shown when expanded). */
  readonly versions: readonly HistoryPanelVersion[];
  /** What a collapsed session shows: its start, named versions, its end. */
  readonly collapsed: readonly HistoryPanelVersion[];
  /** The version holding the file as the session found it. */
  readonly startVersion: number | null;
}

/** The file's saved history, grouped. */
export interface HistoryPanelSaved {
  readonly named: readonly HistoryPanelVersion[];
  readonly sessions: readonly HistoryPanelSession[];
  /** Versions older than sessions, newest first. */
  readonly older: readonly HistoryPanelVersion[];
}

export const EMPTY_HISTORY_SAVED: HistoryPanelSaved = { named: [], sessions: [], older: [] };

export interface HistoryPanelOptions {
  readonly timeline: ReadSignal<HistoryTimeline>;
  readonly saved: ReadSignal<HistoryPanelSaved>;
  readonly selectedVersion: ReadSignal<number | null>;
  readonly selectedSession?: ReadSignal<string | null>;
  /** Revert is offered (a writable file, no live share). */
  readonly canRestore: ReadSignal<boolean>;
  /** Apply exactly this many steps. */
  readonly onJump?: (position: number) => void;
  /** Show a saved version — or none (a step was picked). */
  readonly onSelectVersion?: (id: number | null) => void;
  /** Show a session — or none. */
  readonly onSelectSession?: (id: string | null) => void;
  readonly onRestore?: (id: number) => void;
  /** Revert to the file as the session found it. */
  readonly onRevertSession?: (id: string) => void;
  /** Name (or rename) a saved version. */
  readonly onNameVersion?: (id: number) => void;
  /** Name the document as it is now (keep it as a named version). */
  readonly onNameCurrent?: () => void;
  /** Delete every saved version of the file. */
  readonly onClear?: () => void;
  /** The file keeps no saved versions (its filesystem has none): Saved says
   *  so and Name This Version… is not offered. */
  readonly versionsUnavailable?: ReadSignal<boolean>;
  /** What to say of the saved versions as a whole (older ones were let go,
   *  new ones are not kept), or null. */
  readonly versionsNotice?: ReadSignal<string | null>;
  /** That an earlier file of the name has versions, which this one may take
   *  over; or null. */
  readonly earlierOffer?: ReadSignal<string | null>;
  readonly onTakeOver?: () => void;
}

/** The label of the state a history starts from. */
export const HISTORY_BASE_LABEL = HISTORY_START_LABEL;

// Row ids. A version can sit in several places (named, a session's end and
// the next session's start), so its rows carry where they are.
const BASE_ROW = "start";
const stepRow = (id: number) => `step:${String(id)}`;
const namedRow = (id: number) => `named:${String(id)}`;
const sessionRow = (sid: string) => `session:${sid}`;
const inSessionRow = (sid: string, id: number) => `in:${sid}:${String(id)}`;
const olderRow = (id: number) => `older:${String(id)}`;
const NONE = "";

function glyph(icon: string | undefined, indent = 0): WidgetNode {
  const slot = new Box().w(14).h(14).flexNone();
  if (icon) slot.child(new Icon(icon).w(14).h(14));
  return indent ? new Box().flexRow().flexNone().padL(indent).child(slot) : slot;
}

function sessionGlyph(icon: string | undefined, expanded: boolean): WidgetNode {
  return new Box()
    .flexRow()
    .flexNone()
    .gap(2)
    .child(glyph(expanded ? "chevron-down" : "chevron-right"))
    .child(glyph(icon));
}

function note(text: string): Text {
  return new Text(text).size(13).padX(10).padY(4).foreground(foregroundColor(0.6));
}

type SavedRow = ListViewItem<string> & { readonly version?: number; readonly session?: string };

export class HistoryPanel extends Widget {
  readonly #preview = new Box().flexCol().minH(0).maxH(160).scrollY();

  constructor(opts: HistoryPanelOptions) {
    super("box");
    const { timeline, saved, selectedVersion } = opts;
    const selectedSession = opts.selectedSession ?? signal<string | null>(null);
    const expanded = signal<ReadonlySet<string>>(new Set());
    // Which row of a (possibly repeated) version was picked.
    const pickedRow = signal<string | null>(null);

    // ── Now ──
    const steps = computed<readonly ListViewItem<string>[]>(() => {
      const t = timeline.get();
      const start: HistoryTimelineStep = t.reset ?? { id: 0, label: HISTORY_START_LABEL };
      return [
        { id: BASE_ROW, label: start.label, leading: glyph(start.icon), muted: !t.enabled },
        ...t.steps.map((step, i) => ({
          id: stepRow(step.id),
          label: step.label || UNLABELED_HISTORY_STEP,
          leading: glyph(step.icon),
          muted: !t.enabled || i >= t.position,
        })),
      ];
    });
    const savedPicked = computed(
      () => selectedVersion.get() !== null || selectedSession.get() !== null,
    );
    const currentStep = computed<string>(() => {
      if (savedPicked.get()) return NONE;
      const t = timeline.get();
      const step = t.position > 0 ? t.steps[t.position - 1] : undefined;
      return step ? stepRow(step.id) : BASE_ROW;
    });
    const stepList = widgetKernel(
      new ListView<string>()
        .noBorder()
        .bindRows(steps)
        .bindValue(currentStep)
        .onChange((id) => {
          if (selectedVersion.get() !== null) opts.onSelectVersion?.(null);
          if (selectedSession.get() !== null) opts.onSelectSession?.(null);
          const t = timeline.get();
          if (!t.enabled) return;
          const index = id === BASE_ROW ? 0 : t.steps.findIndex((s) => stepRow(s.id) === id) + 1;
          if (index !== t.position) opts.onJump?.(index);
        }),
    ).semantics({ label: "History" });

    // ── Saved ──
    const savedRows = computed<readonly SavedRow[]>(() => {
      const s = saved.get();
      const open = expanded.get();
      const rows: SavedRow[] = [];
      for (const v of s.named) {
        rows.push({
          id: namedRow(v.id),
          label: v.label,
          detail: v.detail,
          leading: glyph(v.icon ?? "bookmark"),
          version: v.id,
        });
      }
      for (const g of s.sessions) {
        const isOpen = open.has(g.id);
        rows.push({
          id: sessionRow(g.id),
          label: g.label,
          detail: g.detail,
          leading: sessionGlyph(g.icon, isOpen),
          session: g.id,
        });
        for (const v of isOpen ? g.versions : g.collapsed) {
          rows.push({
            id: inSessionRow(g.id, v.id),
            label: v.label,
            detail: v.detail,
            leading: glyph(v.icon ?? "save", 16),
            version: v.id,
          });
        }
      }
      for (const v of s.older) {
        rows.push({
          id: olderRow(v.id),
          label: v.label,
          detail: v.detail,
          leading: glyph(v.icon ?? "save"),
          version: v.id,
        });
      }
      return rows;
    });
    const currentSaved = computed<string>(() => {
      const sid = selectedSession.get();
      if (sid !== null) return sessionRow(sid);
      const vid = selectedVersion.get();
      if (vid === null) return NONE;
      const rows = savedRows.get();
      const picked = pickedRow.get();
      if (picked && rows.some((r) => r.id === picked && r.version === vid)) return picked;
      return rows.find((r) => r.version === vid)?.id ?? NONE;
    });
    const savedList = widgetKernel(
      new ListView<string>()
        .noBorder()
        .bindRows(savedRows)
        .bindValue(currentSaved)
        .onChange((id) => {
          if (typeof id !== "string") return;
          const row = savedRows.get().find((r) => r.id === id);
          if (!row) return;
          pickedRow.set(id);
          if (row.session !== undefined) {
            if (selectedVersion.get() !== null) opts.onSelectVersion?.(null);
            opts.onSelectSession?.(row.session);
          } else if (row.version !== undefined) {
            if (selectedSession.get() !== null) opts.onSelectSession?.(null);
            opts.onSelectVersion?.(row.version);
          }
        }),
    ).semantics({ label: "Saved versions" });
    const unavailable = opts.versionsUnavailable ?? signal(false);
    const noSaved = note("No saved versions yet.").bindVisible(
      computed(() => savedRows.get().length === 0 && !unavailable.get()),
    );
    const noVersions = note("No versions are kept here.").bindVisible(
      computed(() => unavailable.get()),
    );
    const versionsNotice = opts.versionsNotice ?? signal(null);
    const noticed = new Notice()
      .padX(8)
      .padY(4)
      .mL(6)
      .mR(6)
      .size(13)
      .bindText(computed(() => versionsNotice.get() ?? ""))
      .bindVisible(computed(() => versionsNotice.get() !== null));
    const earlierOffer = opts.earlierOffer ?? signal(null);
    const offered = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(10)
      .padY(4)
      .child(
        new Text()
          .size(13)
          .grow()
          .minW(0)
          .foreground(foregroundColor(0.75))
          .bindText(computed(() => earlierOffer.get() ?? "")),
      )
      .child(
        new Button("Take Over")
          .minW(0)
          .flexNone()
          .tooltip("Make them older versions of this file")
          .onClick(() => opts.onTakeOver?.()),
      )
      .bindVisible(computed(() => earlierOffer.get() !== null));
    savedList.bindVisible(computed(() => savedRows.get().length > 0));

    const off = new Notice()
      .padX(8)
      .padY(4)
      .mL(6)
      .mR(6)
      .size(13)
      .text("History is off while this document is shared.")
      .bindVisible(computed(() => !timeline.get().enabled));
    const cleared = note("Earlier steps were cleared.").bindVisible(
      computed(() => timeline.get().reset !== null),
    );
    const dropped = note("")
      .bindText(
        computed(() => {
          const n = timeline.get().dropped;
          return `${String(n)} older step${n === 1 ? "" : "s"} discarded.`;
        }),
      )
      .bindVisible(computed(() => timeline.get().dropped > 0));

    const clear = new Button()
      .look("icon")
      .icon("trash", "Clear History…")
      .flexNone()
      .bindVisible(computed(() => !!opts.onClear && savedRows.get().length > 0))
      .onClick(() => opts.onClear?.());

    const lists = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .scrollY()
      .gap(2)
      .children([
        new Text("Now").style("section").padX(10).padT(4),
        off,
        stepList,
        cleared,
        dropped,
        new Box()
          .flexRow()
          .items("center")
          .padL(10)
          .padR(6)
          .padT(4)
          .children([new Text("Saved").style("section").grow(), clear]),
        noticed,
        offered,
        savedList,
        noSaved,
        noVersions,
      ]);

    // ── The picked version or session ──
    const restore = new Button("Revert")
      .tooltip("Put this version back (you can undo it)")
      .bindEnabled(computed(() => opts.canRestore.get()))
      .onClick(() => {
        const id = selectedVersion.get();
        if (id !== null && opts.canRestore.get()) opts.onRestore?.(id);
      });
    const nameVersion = new Button("Name…")
      .tooltip("Name this version so it is kept for good")
      .bindVisible(computed(() => !!opts.onNameVersion))
      .onClick(() => {
        const id = selectedVersion.get();
        if (id !== null) opts.onNameVersion?.(id);
      });
    const versionDetails = new Box()
      .flexCol()
      .gap(4)
      .children([
        this.#preview.padX(10),
        new Box().flexRow().gap(6).padX(10).children([restore, nameVersion]),
      ])
      .bindVisible(computed(() => selectedVersion.get() !== null));

    const pickedSession = computed(() => {
      const sid = selectedSession.get();
      return sid === null ? null : (saved.get().sessions.find((g) => g.id === sid) ?? null);
    });
    const revertSession = new Button("Revert to Start")
      .tooltip("Put the file back as this session found it (you can undo it)")
      .bindEnabled(
        computed(() => !(!opts.canRestore.get() || pickedSession.get()?.startVersion == null)),
      )
      .onClick(() => {
        const g = pickedSession.get();
        if (g && g.startVersion != null && opts.canRestore.get()) opts.onRevertSession?.(g.id);
      });
    const showAll = new Button("")
      .bindText(
        computed(() => {
          const g = pickedSession.get();
          if (!g) return "";
          return expanded.get().has(g.id) ? "Show Less" : `Show All (${String(g.versions.length)})`;
        }),
      )
      .bindVisible(
        computed(() => {
          const g = pickedSession.get();
          return !!g && g.versions.length > g.collapsed.length;
        }),
      )
      .onClick(() => {
        const g = pickedSession.get();
        if (!g) return;
        const next = new Set(expanded.get());
        if (next.has(g.id)) next.delete(g.id);
        else next.add(g.id);
        expanded.set(next);
      });
    const sessionDetails = new Box()
      .flexCol()
      .gap(4)
      .children([
        new Text("")
          .size(13)
          .padX(10)
          .foreground(foregroundColor(0.7))
          .bindText(
            computed(() => {
              const g = pickedSession.get();
              return g ? `${g.label} · ${g.detail}` : "";
            }),
          ),
        new Box().flexRow().gap(6).padX(10).children([revertSession, showAll]),
      ])
      .bindVisible(computed(() => pickedSession.get() !== null));

    const details = new Box()
      .flexCol()
      .flexNone()
      .gap(4)
      .padT(4)
      .padB(8)
      .borderTop(foregroundColor(0.15))
      .children([versionDetails, sessionDetails])
      .bindVisible(savedPicked);

    const nameCurrent = new Button("Name This Version…")
      .tooltip("Keep the document as it is now as a named version")
      .onClick(() => opts.onNameCurrent?.());
    const footer = new Box()
      .flexRow()
      .flexNone()
      .padX(10)
      .padY(6)
      .borderTop(foregroundColor(0.15))
      .child(nameCurrent)
      .bindVisible(
        computed(() => !!opts.onNameCurrent && !savedPicked.get() && !unavailable.get()),
      );

    this.flexCol().fill().minH(0).minW(0).gap(4).padT(4).children([lists, details, footer]);

    // Keep the current step in view.
    this.own(
      effect(() => {
        const id = currentStep.get();
        const index = steps.get().findIndex((row) => row.id === id);
        queueMicrotask(() => {
          if (this.lifecycle === "mounted" && index >= 0) stepList.revealIndex(index);
        });
      }),
    );
    // A version that leaves the list (deleted, pruned) drops its preview.
    this.own(
      effect(() => {
        if (selectedVersion.get() === null) this.setPreview(null);
      }),
    );
  }

  /** Show the selected version's preview — an image, a diff, or its details.
   *  The panel owns the widget from here on and disposes it when replaced. */
  setPreview(content: WidgetNode | null): this {
    this.#preview.clearChildren();
    if (content) this.#preview.child(content);
    return this;
  }
}
