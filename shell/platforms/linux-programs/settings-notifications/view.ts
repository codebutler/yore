// What programs told the user, and which of them may. The desktop shows and
// keeps the notifications (shell/platforms/linux-desktop/notifications.ts);
// this shows what it kept, and what is chosen.
import {
  Box,
  Button,
  Checkbox,
  computed,
  each,
  Frame,
  foregroundColor as fg,
  signal,
  Spacer,
  TabbedPane,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { noticesHost, type Notice } from "../../../../sdk/platform/notices.ts";
import {
  noticeSettings,
  onNoticeSettingsChange,
  setNoticeSettings,
  type NoticeSettings,
} from "../../../../sdk/system/notices.ts";
import { note, rows } from "../panel-parts.ts";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/** Both tabs are this high, so the window stays as it is. */
const TAB_HEIGHT = 300;

/** The programs that told something, and those that may not, by name. */
export function programsOf(
  notices: readonly Notice[],
  { muted }: NoticeSettings,
): readonly { readonly program: string; readonly name: string }[] {
  const names = new Map(Object.entries(muted));
  for (const { program, programName } of notices) names.set(program, programName);
  return [...names]
    .map(([program, name]) => ({ program, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function buildNotificationsView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, notificationsView);
  return { dispose };
}

function notificationsView(cx: ViewCx): { root: Window } {
  const settings = signal(noticeSettings());
  onCleanup(
    onNoticeSettingsChange(() => {
      settings.set(noticeSettings());
    }),
  );
  const change = (what: Partial<NoticeSettings>) => {
    setNoticeSettings(what);
    settings.set(noticeSettings());
  };
  const notices = signal<readonly Notice[]>([]);
  /** One that is as it was keeps its row. */
  const read = (now: readonly Notice[]) => {
    const known = new Map(notices.get().map((each) => [JSON.stringify(each), each]));
    notices.set(now.map((each) => known.get(JSON.stringify(each)) ?? each));
  };
  const host = noticesHost();
  if (host) {
    const ask = () => {
      host.read().then(read, () => {
        // Another desktop: it does not say.
        notices.set([]);
      });
    };
    onCleanup(host.subscribe(ask));
    ask();
  }
  const programs = computed(() => programsOf(notices.get(), settings.get()));
  const none = computed(() => notices.get().length === 0);

  const entry = (notice: Notice) =>
    new Box()
      .flexCol()
      .gap(2)
      .padY(6)
      .padX(8)
      .borderBottom(fg(0.12))
      .child(
        new Box()
          .flexRow()
          .gap(8)
          .child(
            new Text(notice.programName).size(14).foreground(fg(0.65)).grow().minW(0).ellipsis(),
          )
          .child(
            new Text(clock.format(notice.at) + (notice.shown ? "" : ", not shown"))
              .size(14)
              .foreground(fg(0.65))
              .flexNone(),
          ),
      )
      .child(new Text(notice.title).size(16))
      .children(notice.text ? [new Text(notice.text).size(14).preWrap().lineHeight(1.3)] : []);

  const history = new Box()
    .flexCol()
    .gap(8)
    .h(TAB_HEIGHT)
    .child(
      each(
        notices,
        entry,
        new Box().flexCol().grow().minH(0).scrollY().border(fg(0.2)),
      ).bindVisible(computed(() => !none.get())),
    )
    .child(note("Nothing since you logged in.").bindVisible(none))
    .child(new Spacer().bindVisible(none))
    .child(
      new Box().flexRow().child(
        new Button("Clear").bindEnabled(computed(() => !none.get())).onClick(() => {
          host?.clear().catch((error: unknown) => {
            console.warn("[notifications] they are not cleared:", String(error));
          });
        }),
      ),
    );
  const mayShow = new Box()
    .flexCol()
    .gap(8)
    .h(TAB_HEIGHT)
    .child(note("Those with a tick may show you something. A program is listed once it has."))
    .child(
      each(
        computed(() => programs.get().map(({ program }) => program)),
        (program) => {
          const name = programs.get().find((each) => each.program === program)?.name ?? program;
          return new Checkbox(name)
            .flexNone()
            .bindChecked(computed(() => !Object.hasOwn(settings.get().muted, program)))
            .onChange((may) => {
              const { [program]: _was, ...others } = settings.get().muted;
              change({ muted: may ? others : { ...others, [program]: name } });
            });
        },
        new Box().flexCol().gap(4).grow().minH(0).p(8).scrollY().border(fg(0.2)),
      ),
    );
  const tab = signal<"history" | "programs">("history");
  const tabs = new TabbedPane(
    [
      { value: "history", label: "History" },
      { value: "programs", label: "Programs" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => {
      if (value === "history" || value === "programs") tab.set(value);
    })
    .pane("history", history)
    .pane("programs", mayShow);
  tabs.panes.p(8);

  return {
    root: cx.window
      .title("Notifications")
      .flexCol()
      .gap(12)
      .p(12)
      .child(
        new Frame().section("bell-off", "Quiet").child(
          rows(
            new Checkbox("Do Not Disturb")
              .bindChecked(computed(() => settings.get().quiet))
              .onChange((quiet) => {
                change({ quiet });
              }),
            note("Only what cannot wait is shown, such as a battery that is almost empty."),
          ),
        ),
      )
      .child(tabs),
  };
}
