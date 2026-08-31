// view-processes.ts — the Processes tab: every running app + active service
// in the OS DataTable (same component + persist key as the
// classic app), with Quit (cooperative) / Kill (forceful) / Stop actions.
// Driven by the registry's process/service-changed bus topics plus a 1s poll
// (window counts can change without either topic firing).

import {
  Box,
  StatusBar,
  EmptyState,
  DataTable,
  signal,
  computed,
  RButton as CellButton,
  RIcon as CellIcon,
  RSpan as CellSpan,
  rAccent,
  rDanger,
  rForeground,
  type RWidget,
} from "../../../sdk/gui/toolkit.ts";
import { on } from "../../bus.ts";
import {
  quitApp,
  killApp,
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../../app-registry.ts";
import { listProcessRows, processSummary, type ProcessRow } from "./catalog.ts";

export function buildProcessesTab(): Box {
  const rows = signal<ProcessRow[]>([]);
  const refresh = (): void => rows.set(listProcessRows());
  refresh();
  const empty = computed(() => rows.get().length === 0);

  const table = new DataTable<ProcessRow>()
    .persist("internals.processes")
    .columns([
      {
        id: "label",
        header: "App",
        accessor: (r) => r.label,
        cell: labelCell,
        sortable: true,
        width: 280,
        minWidth: 120,
      },
      {
        id: "windows",
        header: "Windows",
        accessor: (r) => (r.isVisual || r.isService ? -1 : r.windowCount),
        cell: (r) => (r.isVisual || r.isService ? "—" : String(r.windowCount)),
        align: "right",
        sortable: true,
        width: 100,
      },
      {
        id: "tray",
        header: "Tray",
        accessor: (r) => (r.isVisual || r.isService ? -1 : r.hasTray ? 1 : 0),
        cell: (r) => (r.isVisual || r.isService ? "—" : r.hasTray ? "yes" : "—"),
        align: "right",
        sortable: true,
        width: 80,
      },
      {
        id: "actions",
        header: "Actions",
        accessor: () => "",
        cell: actionsCell,
        sortable: false,
        resizable: false,
        align: "right",
        width: 140,
      },
    ])
    .bindData(rows)
    .bindVisible(computed(() => !empty.get()));

  const emptyEl = new EmptyState("Nothing running.").bindVisible(empty);

  const footer = new StatusBar().bindText(computed(() => processSummary(rows.get())));

  const root = new Box().flexCol().fill().minH(0).selectable().child(table);
  root.child(emptyEl);
  root.child(footer);

  const offProc = on(TOPIC_PROCESSES_CHANGED, refresh);
  const offSvc = on(TOPIC_SERVICES_CHANGED, refresh);
  const tick = setInterval(refresh, 1000);
  root.own(() => {
    offProc();
    offSvc();
    clearInterval(tick);
  });
  return root;
}

// The classic buildProcLabelCell: optional 18px icon (baseline-shifted
// -0.2em), the label text, and an uppercase kind tag for services/visuals.
function labelCell(r: ProcessRow): RWidget {
  const wrap = new CellSpan();
  if (r.isService) {
    wrap.child(new CellSpan(r.label));
    wrap.child(kindTag("service"));
    return wrap;
  }
  if (r.icon) {
    // Manifest icons are "px-<name>" classes; Icon() takes the bare name.
    wrap.child(
      new CellIcon(r.icon.replace(/^px-/, ""))
        .size(18)
        .mR(8)
        .vAlign("middle")
        .color(rForeground(0.85)),
    );
  }
  wrap.child(new CellSpan(r.label));
  if (r.isVisual) wrap.child(kindTag(r.kind));
  return wrap;
}

// .mon-kind-tag
function kindTag(text: string): CellSpan {
  return new CellSpan(text)
    .mL(6)
    .padX(6)
    .size(11)
    .uppercase()
    .letterSpacing(0.05)
    .color(rForeground(0.55))
    .border(rAccent(0.3))
    .rounded(2)
    .vAlign("middle");
}

function processButton(label: string): CellButton {
  return new CellButton()
    .text(label)
    .minW(0)
    .size(14)
    .padX(10)
    .padY(2)
    .border(rAccent(0.5))
    .bg(rAccent(0.08))
    .color(rForeground(0.9))
    .hover((style) => style.bg(rAccent(0.22)))
    .active((style) => style.bg(rAccent(0.34)));
}

function processKillButton(label: string): CellButton {
  return processButton(label)
    .border(rDanger(0.7))
    .bg(rDanger(0.12))
    .color(rDanger(0.95))
    .hover((style) => style.bg(rDanger(0.25)))
    .active((style) => style.bg(rDanger(0.4)));
}

function actionsCell(r: ProcessRow): RWidget {
  const wrap = new CellSpan();
  if (r.isService) {
    if (r.serviceQuit) {
      const quit = r.serviceQuit;
      wrap.child(
        processButton("Stop").onClick(() => {
          try {
            quit();
          } catch (e) {
            console.error("[internals] service quit threw:", r.id, e);
          }
        }),
      );
    }
    return wrap;
  }
  wrap.child(processButton("Quit").onClick(() => quitApp(r.id)));
  wrap.child(
    processKillButton("Kill")
      .mL(4)
      .onClick(() => killApp(r.id)),
  );
  return wrap;
}
