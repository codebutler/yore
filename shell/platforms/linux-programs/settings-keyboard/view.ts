// The keyboard's layouts, how it repeats, and the desktop's keys. The desktop
// does all of it (shell/platforms/linux-desktop/typing.ts); this shows what is
// chosen.
import { environmentOf } from "../../../../sdk/gui/environment.ts";
import {
  Box,
  Button,
  computed,
  Frame,
  Input,
  ListView,
  openQuickOpen,
  signal,
  TabbedPane,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { inputDevicesHost, type KeyboardLayout } from "../../../../sdk/platform/input-devices.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import {
  keyboardInUse,
  keyboardSettings,
  MOST_LAYOUTS,
  onKeyboardInUseChange,
  setKeyboardSettings,
  useLayout,
  type KeyboardLayoutId,
  type KeyboardSettings,
} from "../../../../sdk/system/input.ts";
import { note, PANEL_WIDTH, range, row, rows } from "../panel-parts.ts";
import { shortcutGroups } from "./shortcuts.ts";

const idOf = ({ layout, variant }: KeyboardLayoutId) => `${layout}/${variant}`;

/** Both tabs are this high, so the window stays as it is. */
const TAB_HEIGHT = 344;

/** The longest and the shortest wait before a held key repeats. */
const LONG = 1000;
const SHORT = 150;

export function buildKeyboardView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, keyboardView);
  return { dispose };
}

function keyboardView(cx: ViewCx): { root: Window } {
  const now = signal(keyboardInUse());
  const settings = signal(keyboardSettings());
  onCleanup(
    onKeyboardInUseChange(() => {
      now.set(keyboardInUse());
      settings.set(keyboardSettings());
    }),
  );
  const change = (what: Partial<KeyboardSettings>) => {
    setKeyboardSettings(what);
    settings.set(keyboardSettings());
  };

  const layouts = computed(() => now.get()?.layouts ?? []);
  const picked = signal("");
  const current = computed(
    () => layouts.get().find((each) => idOf(each) === picked.get()) ?? layouts.get()[0],
  );
  const active = computed(() => layouts.get()[now.get()?.active ?? 0]);
  const list = new ListView<string>()
    .h(88)
    .ariaLabel("Layouts")
    .bindRows(
      computed(() =>
        layouts.get().map((each) => ({
          id: idOf(each),
          label: each.name,
          detail: layouts.get().length > 1 && each === active.get() ? "in use" : "",
        })),
      ),
    )
    .bindValue(
      computed(() => {
        const layout = current.get();
        return layout ? idOf(layout) : null;
      }),
    )
    .onChange((id) => {
      picked.set(String(id));
    });
  const use = () => {
    const layout = current.get();
    if (layout) useLayout(layout);
  };
  const add = (all: readonly KeyboardLayout[]) => {
    openQuickOpen(
      {
        anchor: cx.window.measure(),
        placeholder: "Language or layout",
        empty: "No such layout",
        width: PANEL_WIDTH,
        items: all
          .filter((each) => !layouts.get().some((other) => idOf(other) === idOf(each)))
          .map((each) => ({
            id: idOf(each),
            label: each.name,
            detail: [each.layout, each.variant].filter(Boolean).join(" "),
          })),
      },
      environmentOf(list),
    ).onPick(({ id }) => {
      const layout = all.find((each) => idOf(each) === id);
      if (!layout) return;
      picked.set(id);
      change({
        layouts: [...layouts.get(), layout].map(({ layout, variant }) => ({ layout, variant })),
      });
    });
  };
  const small = (text: string) => new Button(text).minW(0);

  const typing = new Box()
    .flexCol()
    .minH(TAB_HEIGHT)
    .gap(12)
    .child(
      new Frame().section("keyboard", "Layouts").child(
        rows(
          list,
          new Box()
            .flexRow()
            .gap(6)
            .child(
              small("Add…")
                .bindEnabled(computed(() => layouts.get().length < MOST_LAYOUTS))
                .onClick(() => {
                  inputDevicesHost()
                    ?.layouts()
                    .then(add)
                    .catch((error: unknown) => {
                      console.error("[keyboard] no layouts", error);
                      void alertDialog("The computer's list of layouts cannot be read.", {
                        title: "Keyboard",
                        parent: cx.window,
                      });
                    });
                }),
            )
            .child(
              small("Remove")
                .bindEnabled(computed(() => layouts.get().length > 1))
                .onClick(() => {
                  const gone = current.get();
                  change({
                    layouts: layouts
                      .get()
                      .filter((each) => each !== gone)
                      .map(({ layout, variant }) => ({ layout, variant })),
                  });
                }),
            )
            .child(
              small("Use")
                .bindEnabled(computed(() => current.get() !== active.get()))
                .onClick(use),
            ),
          note("Ctrl+Alt+Space goes to the next one. The login screen has a choice of its own."),
        ),
      ),
    )
    .child(
      new Frame().section("repeat", "A key that is held").child(
        rows(
          range({
            label: "Repeats after",
            from: "Long",
            to: "Short",
            min: -LONG,
            max: -SHORT,
            step: 50,
            value: computed(() => -settings.get().delay),
            change: (value) => {
              change({ delay: -value });
            },
          }),
          range({
            label: "How fast",
            from: "Never",
            to: "Fast",
            min: 0,
            max: 60,
            step: 5,
            value: computed(() => settings.get().rate),
            change: (value) => {
              change({ rate: value });
            },
          }),
          row("Try it here", new Input().grow().minW(0).ariaLabel("Try it here")),
        ),
      ),
    );

  const keys = new Box()
    .flexCol()
    .gap(2)
    .w(PANEL_WIDTH + 16)
    .h(TAB_HEIGHT)
    .scrollY();
  for (const group of shortcutGroups()) {
    keys.child(new Text(group.label).style("section").padY(6));
    for (const { keys: chord, does } of group.rows)
      keys.child(
        new Box()
          .flexRow()
          .gap(8)
          .child(new Text(does).size(16).grow().minW(0))
          .child(new Text(chord).size(16).flexNone().padR(8)),
      );
  }

  const tab = signal<"typing" | "keys">("typing");
  const tabs = new TabbedPane(
    [
      { value: "typing", label: "Typing" },
      { value: "keys", label: "Shortcuts" },
    ],
    { variant: "connected" },
  )
    .bindValue(tab)
    .onChange((value) => {
      if (value === "typing" || value === "keys") tab.set(value);
    })
    .pane("typing", typing)
    .pane("keys", keys);
  tabs.panes.p(8);
  return {
    root: cx.window.title("Keyboard").flexCol().p(8).child(tabs),
  };
}
