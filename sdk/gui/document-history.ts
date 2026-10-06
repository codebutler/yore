// document-history.ts — the History panel a document window shows: its undo
// steps and the file's saved versions. The documents service builds and
// mounts it (sdk/system/documents/internal/document-history.ts); an app asks
// for one with `buildDocumentHistoryPanel`, never by constructing it. So this
// module is not a Wren service — the panel is neither a Wren class nor a
// Wrench Toolbox control — and toolkit.ts does not export it, as
// sdk/gui/desktop.ts does for the shell's own widgets.

export {
  EMPTY_HISTORY_SAVED,
  HISTORY_BASE_LABEL,
  HistoryPanel,
  type HistoryPanelOptions,
  type HistoryPanelSaved,
  type HistoryPanelSession,
  type HistoryPanelVersion,
} from "./internal/widgets/history-panel.ts";
export {
  EMPTY_HISTORY_TIMELINE,
  UNLABELED_HISTORY_STEP,
  historyLabelParts,
  type HistoryLabel,
  type HistoryTimeline,
  type HistoryTimelineStep,
} from "./internal/history-timeline.ts";
