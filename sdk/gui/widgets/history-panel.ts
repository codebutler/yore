// HistoryPanel — the shared Photoshop-style history of a document's edits.
//
// Two sections over one split: STEPS, the document's undo history as a list
// (the state it starts from, then every step, the applied ones up to the
// current position and the undone ones dimmed after it), and SAVED VERSIONS,
// the file's version history with a preview slot and a Restore button.
//
// Values in, requests out. The panel renders a `HistoryTimeline` and a list
// of versions; a click (or an arrow key) on a step reports the position to
// jump to, a version pick and Restore report the version id. It never undoes
// or restores anything itself — the program applies the request and pushes
// the resulting timeline back. `js/document-history.ts` wires it to a
// document window; every document app gets it from there.

import {
  UNLABELED_HISTORY_STEP,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "../history-timeline.ts";
import { computed, effect, type ReadSignal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { Notice } from "./notice.ts";
import { SectionHeader } from "./section-header.ts";
import { SelectList, type SelectListItem } from "./select-list.ts";
import { SplitView } from "./split-view.ts";
import { foregroundColor } from "./widget.ts";
import type { WidgetNode } from "../widget-kernel.ts";

/** One saved version, as the panel lists it. */
export interface HistoryPanelVersion {
  readonly id: number;
  /** When it was saved, formatted by the program. */
  readonly label: string;
}

export interface HistoryPanelOptions {
  readonly timeline: ReadSignal<HistoryTimeline>;
  readonly versions: ReadSignal<readonly HistoryPanelVersion[]>;
  readonly selectedVersion: ReadSignal<number | null>;
  /** Restore is offered (a writable file, no live share). */
  readonly canRestore: ReadSignal<boolean>;
  /** Apply exactly this many steps. */
  readonly onJump?: (position: number) => void;
  readonly onSelectVersion?: (id: number) => void;
  readonly onRestore?: (id: number) => void;
  /** Persist the steps/versions divider under this key. */
  readonly persistKey?: string;
}

/** The label of the state a history starts from. */
export const HISTORY_BASE_LABEL = "Open";

// The row id of the starting state. Step ids are positive.
const BASE_ROW = 0;

function stepIcon(icon: string | undefined): WidgetNode {
  const slot = new Box().w(14).h(14).flexNone();
  if (icon) slot.child(new Icon(icon).w(14).h(14));
  return slot;
}

function note(text: string): Label {
  return new Label(text).size(13).padX(10).padY(4).color(foregroundColor(0.6));
}

export class HistoryPanel extends Box {
  readonly #preview = new Box().flexCol().minH(0).maxH(160).scrollY();

  constructor(opts: HistoryPanelOptions) {
    super();
    const { timeline } = opts;

    // ── Steps ──
    const stepRows = computed<readonly SelectListItem<number>[]>(() => {
      const t = timeline.get();
      const base: HistoryTimelineStep = t.reset ?? { id: BASE_ROW, label: HISTORY_BASE_LABEL };
      return [
        { id: BASE_ROW, label: base.label, leading: stepIcon(base.icon) },
        ...t.steps.map((step, i) => ({
          id: step.id,
          label: step.label || UNLABELED_HISTORY_STEP,
          leading: stepIcon(step.icon),
          muted: i >= t.position,
        })),
      ];
    });
    const current = computed<number | null>(() => {
      const t = timeline.get();
      return t.position === 0 ? BASE_ROW : (t.steps[t.position - 1]?.id ?? BASE_ROW);
    });
    const steps = new SelectList<number>(stepRows, current, {
      onChange: (id) => {
        const t = timeline.get();
        if (!t.enabled) return;
        const index = id === BASE_ROW ? 0 : t.steps.findIndex((s) => s.id === id) + 1;
        if (index !== t.position) opts.onJump?.(index);
      },
    })
      .grow()
      .minH(0)
      .scrollY()
      .semantics({ label: "Steps" })
      .bindInert(computed(() => !timeline.get().enabled));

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
          return `${n} older step${n === 1 ? "" : "s"} discarded.`;
        }),
      )
      .bindVisible(computed(() => timeline.get().dropped > 0));

    const stepsPane = new Box()
      .flexCol()
      .minH(0)
      .gap(4)
      .children([new SectionHeader("Steps").padX(10).padT(6), off, steps, cleared, dropped]);

    // ── Saved versions ──
    const versionRows = computed<readonly SelectListItem<number>[]>(() =>
      opts.versions.get().map((v) => ({ id: v.id, label: v.label })),
    );
    const versions = new SelectList<number>(versionRows, opts.selectedVersion, {
      onChange: (id) => opts.onSelectVersion?.(id),
      empty: "No saved versions yet.",
    })
      .grow()
      // Three rows stay visible while a preview takes the rest.
      .minH(66)
      .scrollY()
      .semantics({ label: "Saved versions" });
    const restore = new Button("Restore")
      .bindDisabled(computed(() => !opts.canRestore.get() || opts.selectedVersion.get() === null))
      .onClick(() => {
        const id = opts.selectedVersion.get();
        if (id !== null && opts.canRestore.get()) opts.onRestore?.(id);
      });
    this.#preview.padX(10).bindVisible(computed(() => opts.selectedVersion.get() !== null));
    const versionsPane = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .gap(4)
      .children([
        new SectionHeader("Saved versions").padX(10).padT(6),
        versions,
        this.#preview,
        new Box().flexRow().padX(10).padB(8).child(restore),
      ]);

    const split = new SplitView(stepsPane, versionsPane, {
      axis: "y",
      mode: "ratio",
      defaultRatio: 0.55,
      ...(opts.persistKey ? { persistKey: opts.persistKey } : {}),
    });
    this.flexCol().fill().minH(0).minW(0).child(split);

    // A version that leaves the list (deleted, pruned) drops its preview.
    this.own(
      effect(() => {
        if (opts.selectedVersion.get() === null) this.setPreview(null);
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
