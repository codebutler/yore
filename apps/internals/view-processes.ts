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
  Button as CellButton,
  Icon as CellIcon,
  accentColor as accent,
  dangerColor as danger,
  foregroundColor as fg,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { on } from "../../sdk/system/bus.ts";
import {
  quitApp,
  killApp,
  TOPIC_PROCESSES_CHANGED,
  TOPIC_SERVICES_CHANGED,
} from "../../sdk/system/apps.ts";
import { listProcessRows, processSummary, type ProcessRow } from "./catalog.ts";

export function buildProcessesTab(): Box {
  const rows = signal<ProcessRow[]>([]);
  const refresh = (): void => {
    rows.set(listProcessRows());
  };
  refresh();
  const empty = computed(() => rows.get().length === 0);

  const table = new DataTable()
    .persist("internals.processes")
    .columns([
      { id: "label", header: "App", sortable: true, width: 280, minWidth: 120 },
      { id: "windows", header: "Windows", align: "right", sortable: true, width: 100 },
      { id: "tray", header: "Tray", align: "right", sortable: true, width: 80 },
      {
        id: "actions",
        header: "Actions",
        sortable: false,
        resizable: false,
        align: "right",
        width: 140,
      },
    ])
    .bindData(
      computed(() =>
        rows.get().map((r) => {
          const quiet = r.isVisual || r.isService;
          return {
            id: r.id,
            cells: [
              labelCell(r),
              quiet ? "—" : String(r.windowCount),
              quiet ? "—" : r.hasTray ? "yes" : "—",
              actionsCell(r),
            ],
            sortKeys: [r.label, quiet ? -1 : r.windowCount, quiet ? -1 : r.hasTray ? 1 : 0, ""],
          };
        }),
      ),
    )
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
function labelCell(r: ProcessRow): Widget {
  const wrap = new Text().style("inline");
  if (r.isService) {
    wrap.child(new Text(r.label).style("inline"));
    wrap.child(kindTag("service"));
    return wrap;
  }
  if (r.icon) {
    // Manifest icons are "px-<name>" classes; Icon() takes the bare name.
    wrap.child(
      new CellIcon(r.icon.replace(/^px-/, "")).size(18).mR(8).lineAlign(-0.2).foreground(fg(0.85)),
    );
  }
  wrap.child(new Text(r.label).style("inline"));
  if (r.isVisual) wrap.child(kindTag(r.kind));
  return wrap;
}

// .mon-kind-tag
function kindTag(text: string): Text {
  return new Text(text)
    .style("inline")
    .mL(6)
    .padX(6)
    .size(11)
    .uppercase()
    .letterSpacing(0.05)
    .foreground(fg(0.55))
    .border(accent(0.3))
    .rounded(2)
    .lineAlign("middle");
}

export function processButton(label: string): CellButton {
  return new CellButton()
    .text(label)
    .minW(0)
    .size(14)
    .padX(10)
    .padY(2)
    .border(accent(0.5))
    .background(accent(0.08))
    .foreground(fg(0.9))
    .hover(new Style().background(accent(0.22)))
    .active(new Style().background(accent(0.34)));
}

export function processKillButton(label: string): CellButton {
  return processButton(label)
    .border(danger(0.7))
    .background(danger(0.12))
    .foreground(danger(0.95))
    .hover(new Style().background(danger(0.25)))
    .active(new Style().background(danger(0.4)));
}

function actionsCell(r: ProcessRow): Widget {
  const wrap = new Text().style("inline");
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
      .onClick(() => {
        killApp(r.id);
      }),
  );
  return wrap;
}
