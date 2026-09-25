// HistoryPanel — the shared Photoshop-style history of a document's edits.
//
// ONE chronological list, oldest at the top: the file's saved versions from
// before this editing session (a save glyph and a timestamp each), then the
// state the session started from ("Open"), then every step — the applied ones
// up to the current position and the undone ones dimmed after it. Picking a
// step jumps there; picking a saved version previews it under the list, where
// Restore brings it back.
//
// Values in, requests out. The panel renders a `HistoryTimeline` and the
// versions the program chose to list; a click (or an arrow key) reports the
// position to jump to or the version to show, and Restore reports the version
// id. It never undoes or restores anything itself — the program applies the
// request and pushes the resulting values back. `sdk/system/documents/internal/document-history.ts`
// wires it to a document window; every document app gets it from there.

import {
  HISTORY_START_LABEL,
  UNLABELED_HISTORY_STEP,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "../history-timeline.ts";
import { computed, effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { Notice } from "./notice.ts";
import { SelectList, type SelectListItem } from "./select-list.ts";
import { foregroundColor } from "./widget.ts";
import type { WidgetNode } from "../../widget-kernel.ts";

/** One saved version, as the panel lists it. */
export interface HistoryPanelVersion {
  readonly id: number;
  /** When it was saved, formatted by the program. */
  readonly label: string;
}

export interface HistoryPanelOptions {
  readonly timeline: ReadSignal<HistoryTimeline>;
  /** Saved versions to list above the session's start, oldest first. */
  readonly versions: ReadSignal<readonly HistoryPanelVersion[]>;
  readonly selectedVersion: ReadSignal<number | null>;
  /** Restore is offered (a writable file, no live share). */
  readonly canRestore: ReadSignal<boolean>;
  /** Apply exactly this many steps. */
  readonly onJump?: (position: number) => void;
  /** Show a saved version — or none (a step was picked). */
  readonly onSelectVersion?: (id: number | null) => void;
  readonly onRestore?: (id: number) => void;
}

/** The label of the state a history starts from. */
export const HISTORY_BASE_LABEL = HISTORY_START_LABEL;

// Row ids: the start, a step, a saved version.
const BASE_ROW = "start";
const VERSION_PREFIX = "version:";
const stepRow = (id: number) => `step:${id}`;
const versionRow = (id: number) => `${VERSION_PREFIX}${id}`;

function glyph(icon: string | undefined): WidgetNode {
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
    const { timeline, versions, selectedVersion } = opts;

    const rows = computed<readonly SelectListItem<string>[]>(() => {
      const t = timeline.get();
      const start: HistoryTimelineStep = t.reset ?? { id: 0, label: HISTORY_START_LABEL };
      return [
        ...versions.get().map((v) => ({
          id: versionRow(v.id),
          label: v.label,
          leading: glyph("save"),
        })),
        { id: BASE_ROW, label: start.label, leading: glyph(start.icon), muted: !t.enabled },
        ...t.steps.map((step, i) => ({
          id: stepRow(step.id),
          label: step.label || UNLABELED_HISTORY_STEP,
          leading: glyph(step.icon),
          muted: !t.enabled || i >= t.position,
        })),
      ];
    });
    // The selected row: a picked saved version, else the current step.
    const current = computed<string>(() => {
      const picked = selectedVersion.get();
      if (picked !== null) return versionRow(picked);
      const t = timeline.get();
      const step = t.position > 0 ? t.steps[t.position - 1] : undefined;
      return step ? stepRow(step.id) : BASE_ROW;
    });

    const list = new SelectList<string>(rows, current, {
      onChange: (id) => {
        if (id.startsWith(VERSION_PREFIX)) {
          opts.onSelectVersion?.(Number(id.slice(VERSION_PREFIX.length)));
          return;
        }
        if (selectedVersion.get() !== null) opts.onSelectVersion?.(null);
        const t = timeline.get();
        if (!t.enabled) return;
        const index = id === BASE_ROW ? 0 : t.steps.findIndex((s) => stepRow(s.id) === id) + 1;
        if (index !== t.position) opts.onJump?.(index);
      },
    })
      .grow()
      .minH(0)
      .scrollY()
      .semantics({ label: "History" });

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

    // The picked version's preview and its Restore.
    const restore = new Button("Restore")
      .bindDisabled(computed(() => !opts.canRestore.get()))
      .onClick(() => {
        const id = selectedVersion.get();
        if (id !== null && opts.canRestore.get()) opts.onRestore?.(id);
      });
    const details = new Box()
      .flexCol()
      .flexNone()
      .gap(4)
      .padT(4)
      .padB(8)
      .borderTop(foregroundColor(0.15))
      .children([this.#preview.padX(10), new Box().flexRow().padX(10).child(restore)])
      .bindVisible(computed(() => selectedVersion.get() !== null));

    this.flexCol()
      .fill()
      .minH(0)
      .minW(0)
      .gap(4)
      .padT(4)
      .children([off, list, cleared, dropped, details]);

    // Keep the selected row (normally the current step) in view.
    this.own(
      effect(() => {
        const id = current.get();
        const index = rows.get().findIndex((row) => row.id === id);
        queueMicrotask(() => {
          if (this.lifecycle === "mounted") list.childNodes[index]?.scrollIntoView();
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
