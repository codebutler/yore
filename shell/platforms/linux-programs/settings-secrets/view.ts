// The Secrets panel: what programs saved on the left with the keyrings that
// hold it, one of them on the right. store.ts does the work.
import { environmentOf } from "../../../../sdk/gui/environment.ts";
import {
  autoLength,
  Box,
  Button,
  Checkbox,
  Command,
  computed,
  dangerColor,
  each,
  EmptyState,
  foregroundColor as fg,
  fr,
  Icon,
  Input,
  inputColor,
  ListDetail,
  ListView,
  Menu,
  SearchField,
  StatusBar,
  Text,
  untrack,
  windowColor,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { openContextMenu } from "../../../../sdk/gui/menu.ts";
import { bindWidget } from "../../../../sdk/gui/reactive.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import type { SecretCollection, SecretItem } from "../../../../sdk/platform/secrets.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import {
  alertDialog,
  customDialog,
  messageDialog,
  promptDialog,
} from "../../../../sdk/system/dialog.ts";
import { detailsOf, nameOf, type SecretsStore } from "./store.ts";

/** How long a shown password stays while the user is elsewhere: long enough to
 *  type it there. */
const AWAY_MS = 15_000;
const DOTS = "•".repeat(12);
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function buildSecretsView(win: Window, store: SecretsStore): { dispose(): void } {
  const { dispose } = mountView(win, (cx) => secretsView(cx, store));
  return { dispose };
}

/** What was wrong with the passwords, "" when nothing was. The fields come back
 *  empty, apart from those `keep` has text for. */
interface Verdict {
  readonly wrong: string;
  readonly keep?: readonly string[];
  /** Something more to answer. */
  readonly also?: () => Checkbox;
}

/** Asks for passwords, once more with what was wrong, until `accept` finds
 *  nothing wrong or the user says no; whether they were taken. */
async function askUntilRight(
  options: {
    readonly parent: Window;
    readonly signal: AbortSignal;
    readonly title: string;
    readonly message: string;
    readonly fields: readonly string[];
    readonly okLabel: string;
  },
  accept: (typed: readonly string[]) => Promise<Verdict> | Verdict,
): Promise<boolean> {
  const { parent, signal, title, message, fields, okLabel } = options;
  let last: Verdict = { wrong: "" };
  for (;;) {
    const inputs = fields.map((name, at) =>
      new Input()
        .type("password")
        .ariaLabel(name)
        .value(last.keep?.[at] ?? "")
        .wFull(),
    );
    const body = new Box().flexCol().gap(8).w(300).child(new Text(message));
    for (const [at, input] of inputs.entries()) {
      if (fields.length > 1) body.child(new Text(fields[at] ?? "").style("caption"));
      body.child(input);
    }
    body.child(
      new Checkbox(fields.length > 1 ? "Show the passwords" : "Show the password").onChange(
        (on) => {
          for (const input of inputs) input.type(on ? "text" : "password");
        },
      ),
    );
    if (last.wrong) body.child(new Text(last.wrong).foreground(dangerColor()));
    if (last.also) body.child(last.also());
    const dialog = customDialog({
      parent,
      signal,
      title,
      body,
      okLabel,
      cancelLabel: "Cancel",
      initialFocus: inputs[0] ?? null,
    });
    if (!(await dialog.result())) return false;
    last = await accept(inputs.map((input) => input.getValue()));
    if (!last.wrong) return true;
  }
}

function secretsView(cx: ViewCx, store: SecretsStore): { root: Window } {
  const { window } = cx;
  const over = new AbortController();
  onCleanup(() => {
    over.abort();
  });
  const on = { parent: window, signal: over.signal };
  const { current, shown, keyrings } = store;
  const has = computed(() => current.get() !== null);
  const open = computed(() => keyrings.get().some(({ locked }) => !locked));
  /** The keyring that is meant where none is named. */
  const main = () => {
    const all = keyrings.get();
    const its = current.get()?.collection;
    const lasting = all.filter(({ temporary }) => !temporary);
    return (
      lasting.find(({ path }) => path === its) ??
      lasting.find((each) => each.isDefault) ??
      lasting[0]
    );
  };

  /** The same, with nobody at another computer to see it. */
  const askPasswords: typeof askUntilRight = async (options, accept) => {
    const letGo = await store.keepPrivate();
    return askUntilRight(options, accept).finally(letGo);
  };

  let busy = false;
  /** Does something for the user, one thing at a time, and says so when it
   *  cannot be done. */
  const act = (work: () => Promise<unknown>) => () => {
    if (busy) return;
    busy = true;
    work()
      .catch((error: unknown) => {
        if (over.signal.aborted) return;
        console.warn("[secrets]", String(error));
        return alertDialog(errorText(error), { title: "Secrets", ...on });
      })
      .finally(() => {
        busy = false;
      });
  };
  const trusted = async () =>
    store.trusted() ||
    (await askPasswords(
      {
        ...on,
        title: "Is It You?",
        message: "Type your login password to see or copy what is kept here.",
        fields: ["Login password"],
        okLabel: "Go On",
      },
      async ([typed = ""]) => ({ wrong: await store.trust(typed) }),
    ));

  // Nobody looks at it, or somebody else might: minimized, on another desktop,
  // behind the lock screen (which takes the keyboard), or left for a while.
  let away: ReturnType<typeof setTimeout> | undefined;
  const leave = (gone: boolean) => {
    clearTimeout(away);
    if (gone) away = setTimeout(store.hide, AWAY_MS);
  };
  window.onSuspendedChange((suspended) => {
    if (suspended) store.hide();
  });
  window.onActiveChange((active) => {
    leave(!active);
  });
  onCleanup(() => {
    leave(false);
  });

  const showOrHide = act(async () => {
    if (shown.get()) store.hide();
    else if (await trusted()) {
      await store.show();
      // The user may have gone while it was asked for and read.
      if (window.isSuspended()) store.hide();
      else leave(!window.isActive());
    }
  });
  const copy = act(async () => {
    if (await trusted()) await store.copy();
  });
  const rename = act(async () => {
    const item = current.get();
    if (!item) return;
    const name = await promptDialog("Only the name here changes: programs find it as before.", {
      ...on,
      title: "Rename",
      defaultValue: item.label,
      okLabel: "Rename",
    });
    if (name && name !== item.label) await store.rename(name);
  });
  const remove = act(async () => {
    const item = current.get();
    if (!item) return;
    // Enter and Escape are Cancel: it cannot be brought back.
    const answer = await messageDialog(
      `Remove “${nameOf(item)}”? The program that saved it asks you for the password again.`,
      { ...on, title: "Remove", buttons: ["Cancel", "Remove"] },
    );
    if (answer === "Remove" && current.get()?.path === item.path) await store.remove();
  });
  const unlock = (keyring: SecretCollection) =>
    act(async () => {
      if (!store.takesPasswords.get()) await store.unlock(keyring.path);
      else
        await askPasswords(
          {
            ...on,
            title: "Unlock",
            message: `Type the password of the keyring “${keyring.label}”. It is your login password, unless one of the two was changed.`,
            fields: ["Password"],
            okLabel: "Unlock",
          },
          async ([typed = ""]) => ({ wrong: await store.unlockWith(keyring.path, typed) }),
        );
    });
  const changePassword = (keyring: SecretCollection | undefined) =>
    act(async () => {
      if (!keyring) return;
      let differs = false;
      let offered = false;
      const also = () =>
        new Checkbox("This keyring has another password").checked(differs).onChange((yes) => {
          differs = yes;
        });
      await askPasswords(
        {
          ...on,
          title: "Change Password",
          message: `Logging in unlocks the keyring “${keyring.label}” only while it has your login password.`,
          fields: ["Current password", "New password", "New password again"],
          okLabel: "Change",
        },
        async ([from = "", to = "", again = ""]) => {
          const once = (wrong: string, keep: readonly string[]) => ({
            wrong,
            keep,
            ...(offered ? { also } : {}),
          });
          if (to !== again) return once("The new passwords are not the same.", [from]);
          if (!to) return once("A keyring without a password would be open to anyone.", [from]);
          const { wrong, notLogin } = await store.changePassword(keyring.path, from, to, differs);
          offered ||= notLogin === true;
          return once(wrong, ["", to, again]);
        },
      );
    });
  const lockAll = act(() => store.lock());

  const commands = {
    show: new Command("secrets.show", "Show Password")
      .icon("eye")
      .bindEnabled(has)
      .bindChecked(computed(() => shown.get() !== null))
      .onRun(showOrHide),
    copy: new Command("secrets.copy", "Copy Password")
      .icon("copy")
      .shortcut("mod+shift+c")
      .bindEnabled(has)
      .onRun(copy),
    rename: new Command("secrets.rename", "Rename…")
      .icon("edit")
      .shortcut("f2")
      .bindEnabled(has)
      .onRun(rename),
    remove: new Command("secrets.remove", "Remove…").icon("trash").bindEnabled(has).onRun(remove),
    find: new Command("secrets.find", "Find").icon("search").shortcut("mod+f"),
    lock: new Command("secrets.lock-all", "Lock All")
      .icon("lock")
      .shortcut("mod+l")
      .group("Keyring")
      .bindEnabled(open)
      .onRun(lockAll),
    change: new Command("secrets.change-password", "Change Password…")
      .icon("shield")
      .group("Keyring")
      .bindEnabled(computed(() => store.takesPasswords.get() && keyrings.get().length > 0))
      .onRun(() => {
        changePassword(main())();
      }),
  };
  for (const command of Object.values(commands)) window.addCommand(command);
  window.titleCommands(["secrets.lock-all", "secrets.change-password"]);

  const search = new SearchField({ placeholder: "Find" }).bindValue(store.query).onInput((text) => {
    store.query.set(text);
  });
  commands.find.onRun(() => {
    search.focus();
  });
  const list = new ListView<string>()
    .grow()
    .minH(0)
    .ariaLabel("Saved passwords")
    .bindRows(
      computed(() => {
        const used = keyrings.get().filter(({ size }) => size > 0);
        const names = new Map(used.map(({ path, label }) => [path, label]));
        return store.found.get().map((item) => ({
          id: item.path,
          label: nameOf(item),
          detail: names.size > 1 ? (names.get(item.collection) ?? "") : "",
        }));
      }),
    )
    .bindValue(computed(() => current.get()?.path ?? null))
    .onChange((path) => {
      store.pick(String(path));
    })
    .onRightClick(({ x, y }) => {
      if (!current.get()) return;
      const { show, copy: copies, rename: renames, remove: removes } = commands;
      openContextMenu(
        x,
        y,
        new Menu()
          .add(show.menuItem())
          .add(copies.menuItem())
          .add(new Menu().separator())
          .add(renames.menuItem())
          .add(removes.menuItem()),
        environmentOf(list),
      );
    });

  const keyringRow = (keyring: SecretCollection) => {
    const { label, locked, size, path, temporary } = keyring;
    const row = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(8)
      .padY(4)
      .child(new Icon(locked ? "lock" : "unlock").flexNone())
      .child(new Text(label || "Keyring").grow().minW(0).ellipsis())
      .child(
        new Text(String(size))
          .foreground(fg(0.55))
          .flexNone()
          .tooltip(size === 1 ? "1 password" : `${String(size)} passwords`),
      );
    if (temporary) return row.tooltip("These go when you log off.");
    row.child(
      new Button(locked ? "Unlock…" : "Lock")
        .minW(0)
        .flexNone()
        .onClick(locked ? unlock(keyring) : act(() => store.lock([path]))),
    );
    if (store.takesPasswords.get())
      row.child(
        new Button()
          .look("tool")
          .icon("shield")
          .tooltip("Change Password…")
          .ariaLabel(`Change the password of ${label}`)
          .flexNone()
          .onClick(changePassword(keyring)),
      );
    return row;
  };
  const rings = new Box().flexCol().flexNone().borderTop(fg(0.15)).padY(4);
  each(keyrings, keyringRow, rings);
  rings.bindVisible(computed(() => keyrings.get().length > 0));

  const left = new Box()
    .flexCol()
    .child(new Box().flexNone().borderBottom(fg(0.15)).child(search.wFull()))
    .child(list)
    .child(rings);

  const detail = (item: SecretItem) => {
    // The names' column is as wide as the longest.
    const about = new Box().gridTracks([autoLength(), fr(1)]).gaps(6, 12);
    const line = (name: string, value: string) =>
      about
        .child(new Text(name).maxW(180).wrapAnywhere())
        .child(new Text(value).minW(0).wrapAnywhere().selectable());
    for (const [name, value] of detailsOf(item)) line(name, value);
    if (item.modified) line("Saved", day.format(item.modified * 1000));
    const small = (label: string) => new Button(label).minW(0).flexNone();
    return new Box()
      .flexCol()
      .gap(12)
      .p(12)
      .grow()
      .minH(0)
      .scrollY()
      .child(new Text(nameOf(item)).style("heading3").wrapAnywhere())
      .child(
        new Box()
          .flexRow()
          .items("start")
          .gap(6)
          .child(
            new Box()
              .grow()
              .minW(0)
              .maxH(140)
              .scrollY()
              .padX(8)
              .padY(5)
              .border(fg(0.3))
              .background(inputColor())
              .child(
                new Text()
                  .codeFont()
                  .preWrap()
                  .wrapAnywhere()
                  .ariaLabel("Password")
                  .bindText(
                    computed(() => {
                      const now = shown.get();
                      if (!now) return DOTS;
                      return now.text ?? `Not text (${String(now.bytes)} bytes)`;
                    }),
                  ),
              ),
          )
          .child(
            small("Show")
              .bindText(computed(() => (shown.get() ? "Hide" : "Show")))
              .onClick(showOrHide),
          )
          .child(small("Copy").onClick(copy)),
      )
      .child(about)
      .child(
        new Box()
          .flexRow()
          .gap(6)
          .child(small("Rename…").onClick(rename))
          .child(small("Remove…").onClick(remove)),
      );
  };
  const nothing = computed(() => {
    if (store.missing.get()) return store.missing.get();
    if (!open.get()) return "Your passwords are locked. Unlock the keyring to see them.";
    if (store.query.get() && !store.found.get().length) return "Nothing here has that in it.";
    return store.found.get().length ? "Choose a password." : "No program has saved a password yet.";
  });
  const right = bindWidget(() => {
    const item = current.get();
    return item
      ? untrack(() => detail(item))
      : new Box().grow().relative().child(new EmptyState().bindText(nothing));
  })
    .flexCol()
    .grow()
    .minH(0);

  return {
    root: window
      .flexCol()
      .fill()
      .background(windowColor())
      .child(new ListDetail(left, right, { persistKey: "secrets", slotPx: 230 }).grow().minH(0))
      .child(
        new StatusBar().child(
          new Text()
            .grow()
            .minW(0)
            .ellipsis()
            .bindText(
              computed(() => {
                if (store.status.get()) return store.status.get();
                if (keyrings.get().length && !open.get()) return "Locked";
                const count = store.found.get().length;
                if (count === 0) return "";
                return count === 1 ? "1 password" : `${String(count)} passwords`;
              }),
            ),
        ),
      ),
  };
}
