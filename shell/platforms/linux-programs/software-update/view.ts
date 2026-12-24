// The window: what waits, how far an update is, what it asks, how it ended.
import {
  Box,
  Button,
  computed,
  DataTable,
  effect,
  EmptyState,
  foregroundColor as fg,
  Input,
  Notice,
  Progress,
  signal,
  StatusBar,
  Text,
  windowColor,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import {
  systemUpdatesHost,
  type SystemUpdatesHost,
} from "../../../../sdk/platform/system-updates.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { byteSize } from "../../../../sdk/std/number-format.ts";
import { now } from "../../../../sdk/std/time.ts";
import { alertDialog, confirmDialog } from "../../../../sdk/system/dialog.ts";
import { moreText } from "../../../../sdk/system/dialog/internal/more.ts";
import { Help } from "../../../../sdk/system/scripting/clients.ts";
import { explained, FRESH_MS, notShown, progressOf, restartText, updateLook } from "./look.ts";

export interface UpdateView {
  /** The window came up: what is shown may be old. */
  readonly shown: () => void;
  dispose(): void;
}

export function buildUpdateView(frame: Window): UpdateView {
  const host = systemUpdatesHost();
  if (!host) {
    const { dispose } = mountView(frame, ({ window: root }: ViewCx) => {
      root
        .fill()
        .child(new EmptyState("Yore can't update this computer. Use your system's own updater."));
      return { root };
    });
    return { shown() {}, dispose };
  }
  const { handle, dispose } = mountView(frame, (cx: ViewCx) => updateView(cx, host));
  return { shown: handle.shown, dispose };
}

function updateView(cx: ViewCx, host: SystemUpdatesHost) {
  const root = cx.window;
  const state = signal(host.read());
  onCleanup(
    host.subscribe(() => {
      state.set(host.read());
    }),
  );
  /** The user has read how the last run ended. One that ended before the
   *  window opened is old news, unless it failed. */
  const before = state.get().run?.outcome;
  const seen = signal(before !== "failed" && before !== "lost" && before !== null);
  const clock = signal(now());
  const tick = setInterval(() => {
    clock.set(now());
  }, 60_000);
  onCleanup(() => {
    clearInterval(tick);
  });
  /** Asked for, and not begun yet: a password may be wanted first. */
  const beginning = signal(false);
  const output = signal<string | null>(null);

  const run = computed(() => state.get().run);
  const running = computed(() => run.get()?.outcome === null);
  const idle = computed(() => !running.get() && !beginning.get());
  const ended = computed(() => (seen.get() || running.get() ? null : run.get()));
  const look = computed(() => updateLook(state.get(), seen.get(), clock.get()));
  const waiting = computed(() => state.get().waiting);

  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      await alertDialog(errorText(error), { title: "Software Update", parent: root });
    }
  };
  const begin = async (work: () => Promise<void>) => {
    if (!idle.get()) return;
    beginning.set(true);
    output.set(null);
    await attempt(work);
    seen.set(false);
    beginning.set(false);
  };
  const check = () => {
    seen.set(true);
    clock.set(now());
    void host.check();
  };

  const header = new Box()
    .flexRow()
    .items("start")
    .gap(12)
    .p(12)
    .child(
      new Box()
        .flexCol()
        .gap(2)
        .grow()
        .minW(0)
        .child(new Text().style("heading3").bindText(computed(() => look.get().headline)))
        .child(new Text().foreground(fg(0.65)).bindText(computed(() => look.get().detail || " "))),
    )
    .child(
      new Button("Check Now")
        // Also while it looks, or the keyboard would lose its place. Another press
        // then waits for the same look.
        .bindEnabled(idle)
        .bindVisible(computed(() => !running.get()))
        .onClick(check),
    )
    .child(
      new Button("Update All")
        .bindEnabled(
          computed(() => idle.get() && !state.get().checking && waiting.get().length > 0),
        )
        .bindVisible(computed(() => !running.get()))
        .onClick(() => void begin(() => host.update())),
    )
    .child(
      new Button("Stop")
        // What has begun to change the packages runs to its end.
        .bindEnabled(
          computed(() => {
            const at = run.get();
            return at?.phase === "preparing" || at?.phase === "downloading" || !!at?.question;
          }),
        )
        .bindVisible(running)
        .onClick(() => void attempt(() => host.cancel())),
    );

  const bar = new Progress();
  const barRow = new Box()
    .flexCol()
    .padX(12)
    .mB(12)
    .bindVisible(computed(() => running.get() && !run.get()?.question))
    .child(bar);
  effect(() => {
    const far = progressOf(run.get());
    bar.value(far === null ? null : Math.round(far * 100));
  });

  const question = computed(() => (running.get() ? (run.get()?.question ?? null) : null));
  const choice = new Input().w(80);
  effect(() => {
    choice.value(question.get()?.preset ?? "");
  });
  const reply = (answer: string) => {
    const asked = question.get();
    if (asked) void attempt(() => host.answer(asked.id, answer));
  };
  const replyChoice = () => {
    reply(choice.getValue().trim());
  };
  choice.onEnter(replyChoice);
  const isChoice = computed(() => question.get()?.kind === "number");
  const unshown = computed(() => {
    const now = run.get();
    return now ? notShown(now, waiting.get()) : "";
  });
  const asks = new Notice()
    .flexCol()
    .gap(8)
    .p(10)
    .marginX(12)
    .mB(12)
    .bindVisible(computed(() => question.get() !== null))
    .child(
      // As long as pacman likes: the buttons below stay in the window.
      new Box()
        .flexCol()
        .gap(8)
        .maxH(140)
        .scrollY()
        .child(new Text().preWrap().bindText(computed(() => question.get()?.text ?? "")))
        .child(
          new Text()
            .foreground(fg(0.65))
            .bindText(unshown)
            .bindVisible(computed(() => unshown.get() !== "")),
        ),
    )
    .child(
      new Box()
        .flexRow()
        .justify("end")
        .gap(6)
        .child(choice.bindVisible(isChoice))
        .child(new Button("Answer").bindVisible(isChoice).onClick(replyChoice))
        .child(
          new Button("No").bindVisible(computed(() => !isChoice.get())).onClick(() => {
            reply("n");
          }),
        )
        .child(
          new Button("Yes").bindVisible(computed(() => !isChoice.get())).onClick(() => {
            reply("y");
          }),
        ),
    );

  const problem = computed(() =>
    explained(ended.get()?.error || (idle.get() ? state.get().checkError : "")),
  );
  const failed = new Notice("error")
    .flexCol()
    .items("start")
    .gap(8)
    .p(10)
    .marginX(12)
    .mB(12)
    .bindVisible(computed(() => problem.get().says !== "" && !running.get()))
    .child(
      new Text()
        .preWrap()
        .selectable()
        .bindText(computed(() => problem.get().says)),
    )
    .child(
      new Button("Help").bindVisible(computed(() => problem.get().hasHelp)).onClick(
        () =>
          void attempt(async () => {
            await Help.open({ app: "software-update" });
          }),
      ),
    )
    .child(moreText(computed(() => problem.get().more)));

  const restart = computed(() => (running.get() ? "none" : state.get().restart));
  const again = new Notice()
    .flexRow()
    .items("center")
    .gap(12)
    .p(10)
    .marginX(12)
    .mB(12)
    .bindVisible(computed(() => restart.get() !== "none"))
    .child(
      new Text()
        .grow()
        .minW(0)
        .bindText(computed(() => restartText(restart.get()))),
    )
    .child(
      new Button("Restart Yore")
        .bindVisible(computed(() => restart.get() === "desktop"))
        .onClick(() => void attempt(() => host.restartDesktop())),
    );

  const table = new DataTable()
    .columns([
      { id: "name", header: "Name", sortable: true, width: 220 },
      { id: "from", header: "Installed", width: 130 },
      { id: "to", header: "New", width: 130 },
      { id: "size", header: "Download", sortable: true, width: 80, align: "right" },
    ])
    .grow()
    .minH(0)
    .bindVisible(computed(() => waiting.get().length > 0 && output.get() === null))
    .bindData(
      computed(() =>
        waiting.get().map(({ name, version, from, size }) => ({
          id: name,
          cells: [name, from ?? "Not installed", version, size ? byteSize(size) : "–"],
          sortKeys: [name, from ?? "", version, size],
        })),
      ),
    );
  const log = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .p(10)
    .bindVisible(computed(() => output.get() !== null))
    .child(
      new Text()
        .style("codeBlock")
        .preWrap()
        .selectable()
        .bindText(computed(() => output.get() ?? "")),
    );
  // What pacman says goes on: it is asked for again as the run goes on.
  effect(() => {
    run.get();
    if (output.get() !== null) void readOutput();
  });
  async function readOutput() {
    const said = await host.output().catch(errorText);
    if (output.get() !== null) output.set(said);
  }

  const previous = computed(() => state.get().previous);
  const goBack = async () => {
    const to = previous.get();
    if (!to) return;
    const ok = await confirmDialog(
      `Go back to Yore ${to}?\n\nUpdates will skip the version you have now.`,
      { title: "Go Back", okLabel: "Go Back", parent: root },
    );
    if (ok) await begin(() => host.goBack());
  };
  const total = computed(() =>
    waiting.get().reduce((sum, { size }) => sum + size, state.get().wayBack?.size ?? 0),
  );
  const status = new StatusBar()
    .child(
      new Text().grow().bindText(
        computed(() => {
          const { installed } = state.get();
          const yore = installed ? `Yore ${installed}` : "Yore isn't installed as a package";
          return total.get() ? `${yore} · ${byteSize(total.get())} to download` : yore;
        }),
      ),
    )
    .child(
      new Button("Go Back…")
        .look("ghost")
        .padY(0)
        .bindTooltip(
          computed(() =>
            previous.get() ? `To Yore ${previous.get() ?? ""}` : "No earlier version available",
          ),
        )
        .bindEnabled(computed(() => idle.get() && previous.get() !== null))
        .onClick(() => void goBack()),
    )
    .child(
      new Button()
        .look("ghost")
        .padY(0)
        .bindText(computed(() => (output.get() === null ? "Show Details" : "Hide Details")))
        .bindEnabled(computed(() => run.get() !== null))
        .onClick(() => {
          if (output.get() !== null) output.set(null);
          else {
            output.set("");
            void readOutput();
          }
        }),
    );

  root
    .flexCol()
    .fill()
    .background(windowColor())
    .child(header)
    .child(barRow)
    .child(asks)
    .child(failed)
    .child(again)
    .child(new Box().flexCol().grow().minH(0).borderTop(fg(0.2)).child(table).child(log))
    .child(status);
  return {
    root,
    shown: () => {
      const { checked, checking } = host.read();
      clock.set(now());
      if (idle.get() && !checking && now() - (checked ?? 0) > FRESH_MS) void host.check();
    },
  };
}
