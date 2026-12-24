// The Chooser's window: the kinds as Filer's icons at the left, what is found
// of the chosen one in a list at the right, and under it what can be done with
// the thing that is picked. What is there and what it is doing is
// sdk/system/nearby.ts's.
import {
  Box,
  Button,
  Checkbox,
  computed,
  DataTable,
  effect,
  foregroundColor as fg,
  Icon,
  IconGrid,
  inputColor,
  signal,
  untrack,
  warningColor as warning,
  type DataTableColumn,
  type IconName,
  type Widget,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { fileTileWidth } from "../../../../sdk/gui/desktop.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { alertDialog, confirmDialog } from "../../../../sdk/system/dialog.ts";
import {
  openNearby,
  type NearbyKind,
  type NearbyKindId,
  type NearbyOffer,
  type NearbyThing,
} from "../../../../sdk/system/nearby.ts";
import { nextAsk } from "./asks.ts";
import { openOffer } from "./open.ts";
import { askQuestion, askToJoin, showProperties, tellWhy } from "./sheets.ts";
import {
  firstOf,
  iconOf,
  isKind,
  isUsed,
  kindOf,
  KINDS,
  nothingOf,
  OFFER_IDS,
  OFFERS,
  signOf,
  statusOf,
  switchOnOf,
  verbsOf,
} from "./words.ts";

/** Filer's own icon size. */
const ICON = 24;
const TILE = fileTileWidth(ICON);
const PAD = 12;
/** Two columns of tiles, the grid's own margins and the well's border. */
const LEFT = 2 * TILE + 8 + 2 * 6 + 2;
/** The row under the icons, and the one under the list. */
const ROW = 26;

/** The sunken ground a list stands on. */
const well = (inside: Widget) =>
  new Box()
    .flexCol()
    .grow()
    .minW(0)
    .minH(0)
    .border(fg(0.45))
    .background(inputColor())
    .child(inside);
const button = (press: () => void) => new Button().minW(72).flexNone().onClick(press);

// Together no wider than the list in the smallest window: the sign at the end
// may be a warning.
const MARK = { header: "", width: 36, minWidth: 36, resizable: false } as const;
const NAME = { id: "name", header: "Name", sortable: true, width: 130 } as const;
function columnsOf(kind: NearbyKindId): readonly DataTableColumn[] {
  if (kind === "computer")
    return [
      { ...MARK, id: "icon" },
      NAME,
      { id: "kind", header: "Kind", sortable: true, width: 120 },
      { ...MARK, id: "sign" },
    ];
  return [
    { ...MARK, id: "used" },
    { ...MARK, id: "icon" },
    NAME,
    { id: "status", header: "Status", sortable: true, width: 120 },
    ...(kind === "wifi" ? [{ ...MARK, id: "sign" }] : []),
  ];
}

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
  const on = { parent: cx.window, signal: ended.signal };
  const nearby = openNearby(ended.signal);
  const wanted = signal<NearbyKindId>("wifi");
  /** What the user picked of each kind. */
  const picks = signal<Partial<Record<NearbyKindId, string>>>({});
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

  const table = new DataTable().rowSelection();

  const grid = new IconGrid()
    .tileWidth(TILE)
    .padX(6)
    .padT(8)
    .arrowKeys()
    .ariaLabel("What to choose")
    .onOpen(() => {
      table.focus();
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
    const box = new Checkbox(name).bindVisible(computed(() => kind.get() !== null));
    // Also when it could not be switched, and is as it was.
    effect(() => {
      nearby.kinds.get();
      box.checked(kind.get()?.radio?.on ?? false);
    });
    const why = computed(() => kind.get()?.why ?? null);
    effect(() => {
      const text = why.get();
      if (text !== null) untrack(() => void alertDialog(text, { ...on, title: name }));
    });
    return box.onChange((isTicked) => {
      const { id } = kind.get() ?? {};
      if (id) nearby.setRadio(id, isTicked);
    });
  };
  // They stand under the icons, and come last for Tab: from the icons it goes
  // to the list.
  const switches = new Box()
    .flexRow()
    .items("center")
    .gap(16)
    .absolute()
    .left(PAD)
    .bottom(PAD)
    .h(ROW)
    .children([
      radio("Wi-Fi", ({ id }) => id === "wifi"),
      radio("Bluetooth", ({ id }) => id !== "wifi"),
    ]);

  // The same picture for the same thing: a table lets go of one it no longer
  // gets.
  const pictures = new Map<string, Icon>();
  let columns: NearbyKindId | null = null;
  effect(() => {
    const kind = shown.get();
    const selected = picked.get()?.id;
    untrack(() => {
      if (kind && kind.id !== columns) {
        columns = kind.id;
        table.data([]).columns(columnsOf(kind.id)).ariaLabel(KINDS[kind.id].label);
        pictures.clear();
      }
      const used = new Set<string>();
      const picture = (id: string, name: IconName, says?: string, warns = false) => {
        const key = JSON.stringify([id, name, says]);
        used.add(key);
        let made = pictures.get(key);
        if (!made) {
          made = new Icon(name).w(16).h(16);
          if (says !== undefined) made.ariaLabel(says).tooltip(says);
          if (warns) made.foreground(warning());
          pictures.set(key, made);
        }
        return made;
      };
      const rows = kind
        ? kind.things.map((thing) => {
            const sign = signOf(kind.id, thing);
            const end = sign ? picture(thing.id, sign.icon, sign.says, sign.warns) : "";
            const look = picture(thing.id, iconOf(thing));
            const cells =
              kind.id === "computer"
                ? [look, thing.label, kindOf(thing), end]
                : [
                    isUsed(kind.id, thing) ? picture(thing.id, "px-check", "In use") : "",
                    look,
                    thing.label,
                    statusOf(kind.id, thing),
                    ...(kind.id === "wifi" ? [end] : []),
                  ];
            return { id: thing.id, cells, selected: thing.id === selected };
          })
        : [];
      table.data(rows).empty(nothingOf(kind));
      for (const key of pictures.keys()) if (!used.has(key)) pictures.delete(key);
    });
  });
  const pick = (id: string) => {
    const kind = kindId.get();
    if (kind) picks.set({ ...picks.get(), [kind]: id });
  };
  table.onRowClick(({ id }) => {
    pick(id);
  });

  const connect = async (kind: NearbyKindId, thing: NearbyThing) => {
    if (kind !== "wifi" || thing.known || thing.secure) {
      nearby.connect(kind, thing.id);
      return;
    }
    const byItself = await askToJoin(thing, on);
    if (byItself !== null) nearby.connect(kind, thing.id, { byItself });
    // Also why the last try failed is over with.
    else nearby.cancel(kind, thing.id);
  };
  const open = async (offer: NearbyOffer, { offers, trouble }: NearbyThing) => {
    const where = offers[offer];
    if (where === undefined) return;
    // Not the one its name says: anybody can call their computer what they
    // like. Return, which may have asked for it, does not also say yes.
    if (
      trouble !== null &&
      !(await confirmDialog(`${trouble}. Open it anyway?`, {
        ...on,
        title: "Unknown Computer",
        okLabel: "Open",
        defaultButton: "cancel",
      }))
    )
      return;
    openOffer(offer, where, cx.window);
  };
  /** Does something with the thing that is picked. The list has the keyboard
   *  again: the button may be greyed by it. */
  const withPicked = (does: (kind: NearbyKindId, thing: NearbyThing) => void) => () => {
    const [kind, thing] = [kindId.get(), picked.get()];
    table.focus();
    if (kind && thing) does(kind, thing);
  };
  const use = withPicked((kind, thing) => {
    const first = firstOf(thing);
    if (first) void open(first, thing);
    else if (thing.can.includes("connect")) {
      // It stays the one picked when it moves up as the one in use.
      pick(thing.id);
      void connect(kind, thing);
    }
  });
  table.onRowDblClick((id) => {
    pick(id);
    use();
  });
  const canCancel = () => picked.get()?.can.includes("cancel") ?? false;
  const letGo = withPicked((kind, { id }) => {
    if (canCancel()) nearby.cancel(kind, id);
    else nearby.disconnect(kind, id);
  });

  // What a thing waits to be told, and why one failed: a sheet for each, one
  // after another.
  let last = "";
  const ask = computed(() => {
    const next = nextAsk(nearby.kinds.get(), last);
    last = next?.key ?? "";
    return next;
  });
  const askKey = computed(() => ask.get()?.key ?? null);
  effect(() => {
    if (askKey.get() === null) return;
    const now = untrack(() => ask.get());
    if (!now) return;
    const over = new AbortController();
    onCleanup(() => {
      over.abort();
    });
    const { kind, thing } = now;
    const { id, question, why } = thing;
    const here = { parent: cx.window, signal: over.signal };
    if (!question) {
      void untrack(() => tellWhy(thing, why ?? "", here)).then((again) => {
        if (again) void connect(kind, thing);
        else nearby.cancel(kind, id);
      });
      return;
    }
    // The one that is answered: it is another each time a digit is typed.
    const asked = computed(() => ask.get()?.thing.question ?? null);
    void untrack(() => askQuestion(thing, question, asked, here)).then((answer) => {
      if (answer)
        nearby.answer(kind, id, asked.get() ?? question, answer.text, {
          byItself: answer.byItself,
        });
      else nearby.cancel(kind, id);
    });
  });

  const can = (what: NearbyThing["can"][number]) =>
    computed(() => picked.get()?.can.includes(what) ?? false);
  const verbs = computed(() => verbsOf(kindId.get() ?? "wifi", picked.get()));
  const isComputer = computed(() => kindId.get() === "computer");
  const isOff = computed(() => shown.get()?.isOff ?? false);
  const isSwitching = signal(false);
  const switchOn = async () => {
    const kind = kindId.get();
    if (!kind) return;
    const { title, ask, yes } = switchOnOf(kind);
    if (!(await confirmDialog(ask, { ...on, title, okLabel: yes }))) return;
    isSwitching.set(true);
    try {
      await nearby.switchOn(kind);
    } catch (error) {
      void alertDialog(errorText(error), { ...on, title });
    } finally {
      isSwitching.set(false);
    }
  };
  /** Why no more are found, where the list is not empty and says it. */
  const why = computed(() => {
    const kind = shown.get();
    return kind && !kind.radio && kind.things.length ? kind.why : null;
  });
  const problem = new Button()
    .look("icon")
    .icon("px-warning-diamond")
    .bindVisible(computed(() => why.get() !== null))
    .onClick(() => {
      const text = why.get();
      if (text !== null) void alertDialog(text, on);
    });
  effect(() => {
    const text = why.get() ?? "";
    problem.tooltip(text).ariaLabel(text);
  });
  const letGoVerb = computed(() => (can("cancel").get() ? "Cancel" : verbs.get().disconnect));
  const buttons = new Box()
    .flexRow()
    .flexWrap("wrap")
    .items("center")
    .justify("between")
    .gap(8)
    .minH(ROW)
    .flexNone()
    .children([
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .children([
          button(
            withPicked((kind, thing) => {
              showProperties(kind, thing, on);
            }),
          )
            .text("Properties…")
            .bindEnabled(computed(() => picked.get() !== null)),
          button(() => void switchOn())
            .bindText(computed(() => switchOnOf(kindId.get() ?? "printer").verb))
            .bindVisible(isOff)
            .bindEnabled(computed(() => !isSwitching.get())),
          problem,
        ]),
      new Box()
        .flexRow()
        .items("center")
        .gap(8)
        .children([
          ...OFFER_IDS.map((offer) => {
            const made = button(withPicked((_kind, thing) => void open(offer, thing)))
              .text(OFFERS[offer])
              // Without YoreNet only files are found.
              .bindVisible(computed(() => isComputer.get() && (offer === "files" || !isOff.get())))
              .bindEnabled(computed(() => picked.get()?.offers[offer] !== undefined));
            return offer === "files" ? made.dialog({ primary: true }) : made;
          }),
          button(
            withPicked((kind, { id }) => {
              nearby.forget(kind, id);
            }),
          )
            .bindText(computed(() => verbs.get().forget))
            .bindVisible(computed(() => !isComputer.get()))
            .bindEnabled(can("forget")),
          button(letGo)
            .bindText(letGoVerb)
            .bindVisible(computed(() => !isComputer.get() && letGoVerb.get() !== ""))
            .bindEnabled(computed(() => can("cancel").get() || can("disconnect").get())),
          button(use)
            .dialog({ primary: true })
            .bindText(computed(() => verbs.get().connect))
            .bindVisible(computed(() => !isComputer.get()))
            .bindEnabled(can("connect")),
        ]),
    ]);
  const right = new Box()
    .flexCol()
    .gap(10)
    .grow()
    .minW(0)
    .children([well(table), buttons])
    .onKeyStroke((sample) => {
      if (sample.kind !== "down" || sample.key !== "Escape" || !canCancel())
        return { type: "ignored" };
      letGo();
      return { type: "consume" };
    });

  let hasBegun = false;
  return {
    root: cx.window.fill().child(
      new Box()
        .flexRow()
        .items("stretch")
        .gap(PAD)
        .p(PAD)
        .grow()
        .minH(0)
        .relative()
        .children([
          new Box()
            .flexCol()
            .gap(10)
            .w(LEFT)
            .flexNone()
            .children([well(grid), new Box().h(ROW).flexNone()]),
          right,
          switches,
        ]),
    ),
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
