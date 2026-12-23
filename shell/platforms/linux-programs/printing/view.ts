// What this user prints, as CUPS has it. This shows it and takes a job out.
import {
  Box,
  Button,
  computed,
  dangerColor as danger,
  effect,
  foregroundColor as fg,
  Icon,
  ListView,
  signal,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { printingHost, type PrintJob } from "../../../../sdk/platform/printing.ts";
import { plainName } from "../../../../sdk/std/plain-name.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";

/** How a job stands, in a word or two. */
export function standingOf({ state, sheets }: PrintJob): string {
  if (state === "stuck") return "Stuck";
  if (state === "waiting") return "Waiting";
  return sheets ? `Printing, ${String(sheets)} ${sheets > 1 ? "sheets" : "sheet"} out` : "Printing";
}

export function buildQueueView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, queueView);
  return { dispose };
}

function queueView(cx: ViewCx): { root: Window } {
  const host = printingHost();
  const jobs = signal<readonly PrintJob[]>(host?.read()?.jobs ?? []);
  if (host)
    onCleanup(
      host.subscribe(() => {
        jobs.set(host.read()?.jobs ?? []);
      }),
    );
  const pick = signal<number | null>(null);
  const picked = computed(() => {
    const now = jobs.get();
    return now.find((each) => each.id === pick.get()) ?? now[0] ?? null;
  });
  const isEmpty = computed(() => !jobs.get().length);

  const list = new ListView<string>()
    .grow()
    .minH(0)
    .selectOnPress()
    .ariaLabel("What is printed")
    .onChange((id) => {
      pick.set(Number(id));
    });
  effect(() => {
    list
      .rows(
        jobs.get().map((job) => ({
          id: String(job.id),
          label: plainName(job.title),
          leading: new Icon(job.state === "stuck" ? "px-warning-diamond" : "px-file-text")
            .size(20)
            .flexNone(),
          detail: `${plainName(job.printer)}: ${standingOf(job)}`,
        })),
      )
      .value(picked.get() ? String(picked.get()?.id) : null);
  });
  const cancel = () => {
    const job = picked.get();
    if (!job) return;
    host?.cancel(job.id).catch((error: unknown) => {
      void alertDialog(error instanceof Error ? error.message : String(error), {
        title: "Print Queue",
        parent: cx.window,
      });
    });
  };
  const trouble = computed(() => picked.get()?.trouble ?? null);
  return {
    root: cx.window
      .flexCol()
      .fill()
      .p(10)
      .gap(10)
      .children([
        list.bindVisible(computed(() => !isEmpty.get())),
        new Box()
          .flexCol()
          .items("center")
          .justify("center")
          .gap(10)
          .grow()
          .minH(0)
          .bindVisible(isEmpty)
          .children([
            new Icon("px-printer").size(48).foreground(fg(0.35)),
            new Text("Nothing is being printed.").size(18),
          ]),
        new Box()
          .flexRow()
          .items("center")
          .gap(10)
          .flexNone()
          .bindVisible(computed(() => !isEmpty.get()))
          .children([
            new Text()
              .size(14)
              .foreground(danger())
              .grow()
              .minW(0)
              .role("status")
              .bindText(computed(() => trouble.get() ?? "")),
            new Button("Cancel Printing").onClick(cancel),
          ]),
      ]),
  };
}
