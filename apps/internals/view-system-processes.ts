// The Processes tab where Yore runs on a computer of its own: every program
// on it, with the processor and memory it uses. Quit asks one of the user's
// to end, Kill ends it.
import { Box, computed, DataTable, signal, StatusBar, Text } from "../../sdk/gui/toolkit.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import {
  endSystemProcess,
  systemProcesses,
  type SystemProcess,
} from "../../sdk/system/processes.ts";
import { formatBytes } from "./store.ts";
import { systemProcessRows, type SystemProcessRow } from "./system-processes.ts";
import { processButton, processKillButton } from "./view-processes.ts";

const EVERY_MS = 2000;

export function buildSystemProcessesTab(): Box {
  const rows = signal<readonly SystemProcessRow[]>([]);
  const ended = new AbortController();
  let last: readonly SystemProcess[] = [];
  let lastAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const look = async () => {
    const now = await systemProcesses();
    if (ended.signal.aborted) return;
    const at = performance.now();
    rows.set(systemProcessRows(now, last, lastAt ? (at - lastAt) / 1000 : 0));
    last = now;
    lastAt = at;
    timer = setTimeout(() => void look(), EVERY_MS);
  };
  void look();

  const end = (row: SystemProcessRow, force: boolean) => {
    try {
      endSystemProcess(row.pid, force);
    } catch (error) {
      console.warn(`[internals] ${row.name} (${String(row.pid)}) was not ended`, error);
    }
  };
  const actions = (row: SystemProcessRow) => {
    const cell = new Text().style("inline");
    if (!row.mine) return cell;
    return cell
      .child(
        processButton("Quit").onClick(() => {
          end(row, false);
        }),
      )
      .child(
        processKillButton("Kill")
          .mL(4)
          .onClick(async () => {
            const sure = await confirmDialog(
              `End ${row.name} now? What it has not saved is lost.`,
              { title: "Kill", okLabel: "Kill", destructive: true, signal: ended.signal },
            );
            if (sure) end(row, true);
          }),
      );
  };

  const table = new DataTable()
    .persist("internals.system-processes")
    .columns([
      { id: "name", header: "Program", sortable: true, width: 160, minWidth: 90 },
      { id: "command", header: "Command", sortable: true, width: 220, minWidth: 80 },
      { id: "pid", header: "ID", align: "right", sortable: true, width: 70 },
      { id: "cpu", header: "Processor", align: "right", sortable: true, width: 90 },
      { id: "memory", header: "Memory", align: "right", sortable: true, width: 90 },
      {
        id: "actions",
        header: "Actions",
        sortable: false,
        resizable: false,
        align: "right",
        width: 130,
      },
    ])
    .bindData(
      computed(() =>
        rows.get().map((row) => ({
          id: String(row.pid),
          cells: [
            row.name,
            row.command,
            String(row.pid),
            `${row.cpu.toFixed(1)}%`,
            row.memory ? formatBytes(row.memory) : "—",
            actions(row),
          ],
          sortKeys: [row.name, row.command, row.pid, row.cpu, row.memory, ""],
          muted: !row.mine,
        })),
      ),
    );

  const footer = new StatusBar().bindText(
    computed(() => {
      const all = rows.get();
      const memory = all.reduce((sum, row) => sum + row.memory, 0);
      const cpu = all.reduce((sum, row) => sum + row.cpu, 0);
      return `${String(all.length)} processes · ${cpu.toFixed(0)}% of a processor · ${formatBytes(memory)}`;
    }),
  );
  const root = new Box().flexCol().fill().minH(0).selectable().child(table).child(footer);
  root.own(() => {
    ended.abort();
    if (timer) clearTimeout(timer);
  });
  return root;
}
