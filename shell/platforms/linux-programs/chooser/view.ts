// The Chooser's window: the kinds as Filer's icons at the left, what is found
// of the chosen one at the right, and under it what can be done with the thing
// that is picked. What is there and what it is doing is sdk/system/nearby.ts's.
import {
  accentColor as accent,
  Box,
  Button,
  Checkbox,
  Color,
  computed,
  dangerColor as danger,
  effect,
  foregroundColor as fg,
  Icon,
  IconGrid,
  Input,
  ListView,
  signal,
  StatusBar,
  Text,
  untrack,
  type IconName,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { fileTileWidth } from "../../../../sdk/gui/desktop.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import {
  openNearby,
  type NearbyKind,
  type NearbyKindId,
  type NearbyQuestion,
  type NearbyThing,
} from "../../../../sdk/system/nearby.ts";
import { openOffer } from "./open.ts";
import {
  batteryIcon,
  detailOf,
  firstOf,
  iconOf,
  isKind,
  KINDS,
  labelOf,
  markOf,
  nothingOf,
  OFFERS,
  offersOf,
  signalLook,
  statusOf,
  switchOnOf,
  verbsOf,
} from "./words.ts";

/** Filer's own icon size. */
const ICON = 48;
/** Two of its columns, and the rule beside them. */
const LEFT = 2 * fileTileWidth(ICON) + 8 + 14 + 1;
const icon = (name: IconName, size = 20) => new Icon(name).w(size).h(size).flexNone();
const say = (text: string) => new Text(text).size(14).foreground(fg(0.8));
const joinsByItself = (on: boolean) =>
  new Checkbox("Join by itself from now on").checked(on).grow();
const button = (label: string, press: () => void) => new Button(label).minW(0).onClick(press);
const line = () => new Box().flexRow().items("center").gap(8);

export interface ChooserView {
  /** Shows a kind (`wifi`, `sound`, `input`, `printer`, `computer`); any other
   *  name changes nothing. */
  choose(kind: string): void;
  /** The icons have the keyboard, to begin with. */
  focus(): void;
  dispose(): void;
}

export function buildChooserView(win: Window): ChooserView {
  const { handle, dispose } = mountView(win, chooserView);
  return { ...handle, dispose };
}

function chooserView(cx: ViewCx) {
  const ended = new AbortController();
  onCleanup(() => {
    ended.abort();
  });
  const nearby = openNearby(ended.signal);
  const wanted = signal<NearbyKindId>("wifi");
  /** What the user picked of each kind; null: nothing, on purpose. */
  const picks = signal<Partial<Record<NearbyKindId, string | null>>>({});
  const shown = computed<NearbyKind | null>(() => {
    const kinds = nearby.kinds.get();
    return kinds.find((each) => each.id === wanted.get()) ?? kinds[0] ?? null;
  });
  const kindId = computed(() => shown.get()?.id ?? null);
  const picked = computed<NearbyThing | null>(() => {
    const kind = shown.get();
    if (!kind) return null;
    const pick = picks.get()[kind.id];
    if (pick === undefined)
      return (
        kind.things.find((each) => each.inUse) ??
        kind.things.find((each) => each.state === "connected") ??
        null
      );
    return kind.things.find((each) => each.id === pick) ?? null;
  });
  const choose = (kind: string) => {
    if (isKind(kind)) wanted.set(kind);
  };

  // Looks for things only while somebody sees the window.
  const isSeen = signal(!cx.window.isSuspended());
  cx.window.onSuspendedChange((suspended) => {
    isSeen.set(!suspended);
  });
  // Printers and computers are looked for with no radio.
  const isOn = computed(
    () => shown.get()?.radio?.on ?? ["printer", "computer"].includes(kindId.get() ?? ""),
  );
  effect(() => {
    const kind = kindId.get();
    if (kind && isOn.get() && isSeen.get()) onCleanup(untrack(() => nearby.look(kind)));
  });

  const list = new ListView<string>().grow().minH(0).selectOnPress();

  const grid = new IconGrid()
    .tileWidth(fileTileWidth(ICON))
    .padX(7)
    .padT(10)
    .arrowKeys()
    .ariaLabel("What to choose")
    .onOpen(() => {
      list.focus();
    });
  const ids = computed(() =>
    nearby.kinds
      .get()
      .map((each) => each.id)
      .join(" "),
  );
  effect(() => {
    const kinds = ids.get().split(" ").filter(isKind);
    untrack(() => {
      grid.clear();
      for (const id of kinds)
        grid.fileTile({ id, title: KINDS[id].label }, KINDS[id].icon).iconSize(ICON);
    });
    const now = kindId.get();
    untrack(() => grid.value(now ? [now] : []));
  });
  grid.onSelectionChange(([id, ...more]) => {
    if (id !== undefined && !more.length) choose(id);
    // One is always chosen: a press beside the icons takes nothing away.
    const now = kindId.get();
    grid.value(now ? [now] : []);
  });

  const radio = (name: string, of: (kind: NearbyKind) => boolean) => {
    const kind = computed(() => nearby.kinds.get().find((each) => each.radio && of(each)) ?? null);
    const box = new Checkbox(`Use ${name}`).bindVisible(computed(() => kind.get() !== null));
    // Also when it could not be switched, and is as it was.
    effect(() => {
      nearby.kinds.get();
      box.checked(kind.get()?.radio?.on ?? false);
    });
    return box.onChange((on) => {
      const { id } = kind.get() ?? {};
      if (id) nearby.setRadio(id, on);
    });
  };
  const radios = computed(() => {
    const kinds = nearby.kinds.get().filter((each) => each.radio);
    return (
      Number(kinds.some(({ id }) => id === "wifi")) + Number(kinds.some(({ id }) => id !== "wifi"))
    );
  });
  // They stand under the icons, and come last for Tab: from the icons it goes
  // to the list.
  const underIcons = (box: Box) => {
    effect(() => {
      box.h(15 + radios.get() * 20);
    });
    return box.flexNone().bindVisible(computed(() => radios.get() > 0));
  };
  const switches = underIcons(new Box())
    .flexCol()
    .gap(6)
    .padX(12)
    .padY(10)
    .borderTop(accent(0.4))
    .absolute()
    .left(0)
    .bottom(0)
    .w(LEFT - 1)
    .children([
      radio("Wi-Fi", ({ id }) => id === "wifi").h(14),
      radio("Bluetooth", ({ id }) => id !== "wifi").h(14),
    ]);
  const left = new Box()
    .flexCol()
    .w(LEFT)
    .flexNone()
    .borderRight(accent(0.4))
    .children([grid, underIcons(new Box())]);

  const marks = new Map<string, Icon>();
  effect(() => {
    const kind = shown.get();
    const things = kind?.things ?? [];
    const used = new Set<string>();
    const rows = things.map((thing) => {
      const name = kind ? markOf(kind.id, thing) : iconOf(thing);
      // The same widget for the same mark: a list compares its rows.
      const key = `${kind?.id ?? ""} ${name} ${thing.id}`;
      used.add(key);
      const leading = marks.get(key) ?? untrack(() => new Icon(name));
      marks.set(key, leading);
      return {
        id: thing.id,
        label: labelOf(thing),
        leading,
        detail: detailOf(kindOf(kind), thing),
      };
    });
    for (const key of marks.keys()) if (!used.has(key)) marks.delete(key);
    list.rows(rows).value(picked.get()?.id ?? null);
  });
  list.bindAriaLabel(
    computed(() => (shown.get() ? KINDS[kindOf(shown.get())].ask.replace(/:$/, "") : "")),
  );
  const pick = (id: string) => {
    const kind = kindId.get();
    if (kind) picks.set({ ...picks.get(), [kind]: id });
  };
  list.onChange((id) => {
    pick(String(id));
  });

  /** The box of an open network that is new. */
  let again: Checkbox | null = null;
  const connect = () => {
    const [kind, thing] = [kindId.get(), picked.get()];
    if (!kind || !thing) return;
    const first = firstOf(thing);
    if (thing.question) focusField();
    else if (first) openOffer(...first, cx.window);
    else if (thing.can.includes("connect")) {
      // It stays the one picked when it moves up as the one in use.
      pick(thing.id);
      nearby.connect(kind, thing.id, { byItself: again?.isChecked() ?? false });
    }
  };
  list.onItemDoubleClick((id) => {
    pick(String(id));
    connect();
  });
  const cancel = () => {
    const [kind, thing] = [kindId.get(), picked.get()];
    if (!kind || !thing || !(thing.can.includes("cancel") || thing.why !== null)) return false;
    nearby.cancel(kind, thing.id);
    return true;
  };

  /** What the thing that is picked wants typed. */
  let field: Input | null = null;
  const focusField = () => {
    field?.focus();
    return field !== null;
  };
  const bodyOf = (kind: NearbyKindId, thing: NearbyThing): Widget => {
    const { question, why, can, id, label, trouble, about } = thing;
    const verbs = verbsOf(kind, thing);
    const answer = (asked: NearbyQuestion, text: string, options?: { byItself?: boolean }) => {
      nearby.answer(kind, id, asked, text, options);
    };
    const quit = button("Cancel", cancel);
    const box = new Box().flexCol().gap(8);
    const ask = (asked: NearbyQuestion, name: string, verb: string, ...more: Widget[]) => {
      const typed = new Input().ariaLabel(name).placeholder(name).grow().minW(0);
      const isEmpty = signal(true);
      // One that is kept stays as it was in this.
      const isNew = asked.kind === "password" && !can.includes("forget");
      const byItself = joinsByItself(true);
      const send = () => {
        const text = typed.getValue();
        if (text) answer(asked, text, isNew ? { byItself: byItself.isChecked() } : {});
      };
      typed
        .onInput((text) => {
          isEmpty.set(text === "");
        })
        .onEnter(send);
      field = typed;
      return box.children([
        ...(why === null ? [] : [new Text(why).size(14).foreground(danger()).role("status")]),
        line().children([typed, ...more]),
        line().children([
          isNew ? byItself : new Box().grow(),
          quit,
          button(verb, send)
            .dialog({ primary: true })
            .bindEnabled(computed(() => !isEmpty.get())),
        ]),
      ]);
    };
    const yesOrNo = (asked: NearbyQuestion, text: string, no: string, yes: string) =>
      box.children([
        say(text).lineHeight(1.3),
        line().children([
          new Box().grow(),
          button(no, cancel),
          button(yes, () => {
            answer(asked, "yes");
          }).dialog({ primary: true }),
        ]),
      ]);
    switch (question?.kind) {
      case "password": {
        const show = new Button("Show").minW(0).ariaLabel("Show the password");
        const body = ask(question, "Password", verbs.connect, show);
        const typed = field?.type("password");
        let isShown = false;
        show.onClick(() => {
          isShown = !isShown;
          typed?.type(isShown ? "text" : "password").focus();
          show.text(isShown ? "Hide" : "Show");
          show.ariaLabel(isShown ? "Hide the password" : "Show the password");
        });
        return body;
      }
      case "code":
        return ask(
          question,
          question.digits ? "The number it shows" : "The code it shows, or came with",
          "OK",
        );
      case "type-there": {
        const { typed } = question;
        const code = Array.from(question.code);
        return box.children([
          say(`Type this on “${label}”, then press Return:`),
          line()
            .gap(4)
            .children([
              new Box()
                .flexRow()
                .gap(4)
                .role("status")
                .ariaLabel(`${code.join(" ")}. ${String(typed)} of ${String(code.length)} typed.`)
                .children(
                  code.map((digit, i) =>
                    new Text(digit)
                      .size(24)
                      .lineHeight(1)
                      .textAlign("center")
                      .w(28)
                      .padY(4)
                      .border(accent(0.6))
                      .background(i < typed ? accent(0.25) : Color.input),
                  ),
                ),
              icon("px-key-return").mL(4),
              new Box().grow(),
              quit,
            ]),
        ]);
      }
      case "same-code":
        return yesOrNo(question, `Does “${label}” show ${question.code} too?`, "No", "Yes");
      case "also-types":
        return yesOrNo(
          question,
          `“${label}” can also type like a keyboard, which few of its kind do. Use it only if you know that it is yours.`,
          "Do Not Use It",
          "Use It",
        );
      case undefined:
        break;
    }
    if (can.includes("cancel"))
      return box.child(
        line().children([
          say(
            kind === "wifi"
              ? "Joining…"
              : kind === "printer"
                ? "Asking the printer…"
                : thing.known
                  ? "Connecting…"
                  : "Hold its button until the light blinks. Keep it close.",
          )
            .grow()
            .minW(0),
          quit,
        ]),
      );
    const row = line();
    if (why !== null || trouble !== null)
      row.child(
        new Text(why ?? (kind === "computer" ? detailOf(kind, thing) : trouble) ?? "")
          .size(14)
          .foreground(danger())
          .grow()
          .minW(0)
          .role("status"),
      );
    else if (about)
      row.child(
        say(kind === "computer" ? detailOf(kind, thing) : about)
          .ellipsis()
          .grow()
          .minW(0),
      );
    else if (thing.wired)
      row.child(say(thing.builtIn ? "It is built in." : "It is plugged in.").grow());
    else if (kind === "wifi" && thing.state === "new")
      // Off: anybody can offer an open network of the same name.
      row.child((again = joinsByItself(false)));
    else row.child(new Box().grow());
    for (const [offer, where] of offersOf(thing))
      row.child(
        button(OFFERS[offer], () => {
          openOffer(offer, where, cx.window);
        }),
      );
    if (can.includes("forget"))
      row.child(
        button(verbs.forget, () => {
          nearby.forget(kind, id);
        }),
      );
    if (can.includes("disconnect"))
      row.child(
        button(verbs.disconnect, () => {
          nearby.disconnect(kind, id);
        }),
      );
    if (can.includes("connect"))
      row.child(button(why === null ? verbs.connect : "Try Again", connect));
    return box.child(row);
  };

  const name = new Text().size(18).ellipsis().grow().minW(0);
  const glyph = icon("px-wifi");
  const battery = icon("px-battery-full", 18);
  const level = new Text().size(13).foreground(fg(0.62));
  const bars = icon("px-cellular-signal-3", 18);
  /** The focus is in the card: what is built anew there hands it on. */
  let isInBody = false;
  const body = new Box().onFocusChange((focused) => {
    isInBody = focused;
  });
  const card = new Box()
    .flexCol()
    .gap(8)
    .p(10)
    .flexNone()
    .border(accent(0.4))
    .background(accent(0.06))
    .role("group")
    .bindVisible(computed(() => picked.get() !== null))
    .children([
      line().children([
        glyph,
        name,
        line()
          .flexNone()
          .foreground(fg(0.75))
          .children([
            line()
              .gap(3)
              .bindVisible(computed(() => typeof picked.get()?.battery === "number"))
              .children([battery, level]),
            bars.bindVisible(computed(() => typeof picked.get()?.signal === "number")),
          ]),
      ]),
      body,
    ]);
  effect(() => {
    const thing = picked.get();
    if (!thing) return;
    card.ariaLabel(thing.label);
    name.text(thing.label);
    glyph.iconName(iconOf(thing));
    if (thing.battery !== null) {
      battery.iconName(batteryIcon(thing.battery));
      level.text(`${String(thing.battery)}%`).ariaLabel(`Battery ${String(thing.battery)}%`);
    }
    if (thing.signal !== null) {
      const [look, said] = signalLook(thing.signal);
      bars.iconName(look).ariaLabel(said);
    }
  });
  // What can be done is built anew only when it changes: how strong a signal
  // is takes nobody's half-typed password away.
  let built = "";
  let asked: NearbyQuestion | null = null;
  effect(() => {
    const [kind, thing] = [kindId.get(), picked.get()];
    const { question = null, why = null, can = [], known = false } = thing ?? {};
    const says = [thing?.trouble, thing?.about, thing?.offers];
    const key = JSON.stringify([kind, thing?.id, thing?.state, why, says, can, known, question]);
    if (key === built && question === asked) return;
    const isNew = question !== null && question !== asked;
    built = key;
    asked = question;
    untrack(() => {
      const hadFocus = isInBody;
      field = null;
      again = null;
      body.replaceChildren(kind && thing ? [bodyOf(kind, thing)] : []);
      if (!(isNew && focusField()) && hadFocus) list.focus();
    });
  });

  let hasBegun = false;
  const isEmpty = computed(() => !shown.get()?.things.length);
  const nothing = computed(() => {
    const kind = shown.get();
    return kind
      ? nothingOf(kind)
      : ([
          "Nothing can be chosen here.",
          "This computer has no Wi-Fi, no Bluetooth, no printing and no network.",
        ] as const);
  });
  const none = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .grow()
    .minH(0)
    .border(accent(0.4))
    .bindVisible(isEmpty)
    .children([
      icon("px-search", 48)
        .foreground(accent(0.45))
        .bindIconName(
          computed(() => (shown.get() ? KINDS[kindOf(shown.get())].icon : "px-search")),
        ),
      new Text().size(20).bindText(computed(() => nothing.get()[0])),
      new Text()
        .size(14)
        .foreground(fg(0.65))
        .maxW(320)
        .textAlign("center")
        .bindText(computed(() => nothing.get()[1])),
    ]);
  // What does not run is switched on from here, also while printers of before
  // are in the list.
  const isSwitching = signal(false);
  const staysOff = signal<string | null>(null);
  const isOff = computed(() => shown.get()?.isOff ?? false);
  const offer = new Box()
    .flexCol()
    .items("center")
    .gap(8)
    .p(10)
    .flexNone()
    .bindVisible(isOff)
    .children([
      new Text()
        .size(14)
        .foreground(danger())
        .role("status")
        .bindVisible(computed(() => staysOff.get() !== null))
        .bindText(computed(() => staysOff.get() ?? "")),
      new Button()
        .bindText(computed(() => switchOnOf(kindOf(shown.get())).verb))
        .bindEnabled(computed(() => !isSwitching.get()))
        .onClick(() => {
          const kind = kindId.get();
          if (!kind) return;
          isSwitching.set(true);
          staysOff.set(null);
          nearby
            .switchOn(kind)
            .catch((error: unknown) => {
              staysOff.set(error instanceof Error ? error.message : String(error));
            })
            .finally(() => {
              isSwitching.set(false);
            });
        }),
      new Text()
        .bindText(computed(() => switchOnOf(kindOf(shown.get())).note))
        .size(14)
        .foreground(fg(0.65))
        .textAlign("center"),
    ]);
  const main = new Box()
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .p(10)
    .gap(8)
    .children([
      new Text()
        .size(16)
        .flexNone()
        .bindText(computed(() => (shown.get() ? KINDS[kindOf(shown.get())].ask : ""))),
      list.bindVisible(computed(() => !isEmpty.get())),
      none,
      offer,
      card,
    ])
    .onKeyStroke((sample) =>
      sample.kind === "down" && sample.key === "Escape" && cancel()
        ? { type: "consume" }
        : { type: "ignored" },
    );

  return {
    root: cx.window
      .flexCol()
      .fill()
      .foreground(fg(0.92))
      .children([
        new Box()
          .flexRow()
          .items("stretch")
          .grow()
          .minH(0)
          .relative()
          .children([left, main, switches]),
        new StatusBar().statusRegion().child(
          new Text()
            .style("inline")
            .ellipsis()
            .minW(0)
            .bindText(
              computed(() => {
                const kind = shown.get();
                return kind ? statusOf(kind, picked.get()) : "";
              }),
            ),
        ),
      ]),
    choose(kind: string) {
      choose(kind);
      grid.focus();
    },
    focus() {
      if (hasBegun) return;
      hasBegun = true;
      grid.focus();
    },
  };
}
const kindOf = (kind: NearbyKind | null): NearbyKindId => kind?.id ?? "wifi";
