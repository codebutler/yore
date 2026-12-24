// The people of this computer: who they are, and what an administrator may do
// about them. Anybody may look, and change their own password and picture.
import {
  Box,
  Button,
  Checkbox,
  computed,
  dangerColor,
  foregroundColor as fg,
  Frame,
  Icon,
  Image,
  Input,
  ListView,
  signal,
  Text,
  type Window,
} from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { scaleImage } from "../../../../sdk/platform/blob.ts";
import {
  computerUsersHost,
  isLoginName,
  loginName,
  whyNotDemoted,
  whyNotRemoved,
  type ComputerUser,
  type ComputerUsersHost,
} from "../../../../sdk/platform/computer-users.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { byteSize } from "../../../../sdk/std/number-format.ts";
import { alertDialog, customDialog, openFileDialog } from "../../../../sdk/system/dialog.ts";
import { readBlob } from "../../../../sdk/system/files.ts";
import { note, PANEL_WIDTH, rows } from "../panel-parts.ts";

/** Pixels a picture has on its longer side. */
const PICTURE_SIZE = 256;

export function buildUsersView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, usersView);
  return { dispose };
}

interface On {
  readonly parent: Window;
  readonly signal: AbortSignal;
}

const caption = (text: string) => new Text(text).style("caption");

interface Field {
  readonly label: string;
  readonly secret?: boolean;
  /** What it holds until the user types in it, from the first field. */
  readonly follows?: (first: string) => string;
}

interface Typed {
  readonly values: readonly string[];
  readonly ticked: boolean;
}

/** Asks until `accept` has nothing against what was typed, or the user says no;
 *  whether it was accepted. */
async function ask(
  on: On,
  options: {
    readonly title: string;
    readonly okLabel: string;
    readonly fields: readonly Field[];
    readonly tick?: string;
  },
  accept: (typed: Typed) => Promise<string | null> | string | null,
): Promise<boolean> {
  let last: Typed = { values: [], ticked: false };
  let wrong = "";
  for (;;) {
    const inputs = options.fields.map(({ label, secret }, at) =>
      new Input()
        .type(secret ? "password" : "text")
        .ariaLabel(label)
        .value(last.values[at] ?? "")
        .wFull(),
    );
    const [first] = inputs;
    for (const [at, { follows }] of options.fields.entries()) {
      const input = inputs[at];
      if (!follows || !input || !first) continue;
      let own = Boolean(input.getValue()) && input.getValue() !== follows(first.getValue());
      input.onInput(() => {
        own = true;
      });
      first.onInput((value) => {
        if (!own) input.value(follows(value));
      });
    }
    const tick = options.tick ? new Checkbox(options.tick, last.ticked) : null;
    const body = new Box().flexCol().gap(6).w(300);
    for (const [at, input] of inputs.entries())
      body.child(caption(options.fields[at]?.label ?? "")).child(input);
    if (tick) body.child(tick);
    if (wrong) body.child(new Text(wrong).foreground(dangerColor()));
    const dialog = customDialog({
      ...on,
      title: options.title,
      body,
      okLabel: options.okLabel,
      cancelLabel: "Cancel",
      initialFocus: first ?? null,
    });
    if (!(await dialog.result())) return false;
    last = { values: inputs.map((input) => input.getValue()), ticked: tick?.isChecked() ?? false };
    wrong = (await accept(last)) ?? "";
    if (!wrong) return true;
  }
}

const NEW_PASSWORD: readonly Field[] = [
  { label: "New password", secret: true },
  { label: "The new password again", secret: true },
];
const differ = (one = "", again = "") =>
  !one ? "Type a password." : one !== again ? "The two passwords are not the same." : null;

/** What `work` could not do, for the user to read; null when it is done. */
const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: unknown) => errorText(error),
  );

async function add(on: On, host: ComputerUsersHost, all: readonly ComputerUser[]) {
  const taken = all.map(({ name }) => name);
  await ask(
    on,
    {
      title: "Add a User",
      okLabel: "Add",
      fields: [
        { label: "Name" },
        { label: "Logs in as", follows: (label) => loginName(label, taken) },
        { label: "Password", secret: true },
        { label: "The password again", secret: true },
      ],
      tick: "Administrator: may change this computer for everybody",
    },
    ({ values: [label = "", name = "", password, again], ticked }) => {
      if (!isLoginName(name))
        return "The name to log in with starts with a small letter, and has small letters, digits, - and _.";
      if (taken.includes(name)) return `There is a user ${name} already.`;
      const wrong = differ(password, again);
      if (wrong !== null) return wrong;
      return problemOf(
        host.add({
          name,
          label: label.trim() || name,
          password: password ?? "",
          isAdministrator: ticked,
        }),
      );
    },
  );
}

async function changePassword(on: On, host: ComputerUsersHost, user: ComputerUser) {
  if (!user.isYou) {
    await ask(
      on,
      { title: `Password of ${user.label}`, okLabel: "Change", fields: NEW_PASSWORD },
      ({ values: [password, again] }) =>
        differ(password, again) ?? problemOf(host.setPassword(user.name, password ?? "")),
    );
    return;
  }
  const changed = await ask(
    on,
    {
      title: "Your Password",
      okLabel: "Change",
      fields: [{ label: "Current password", secret: true }, ...NEW_PASSWORD],
    },
    ({ values: [current = "", password, again] }) =>
      differ(password, again) ?? problemOf(host.setOwnPassword(current, password ?? "")),
  );
  if (changed)
    await alertDialog(
      "You log in with the new password from now on. Passwords that programs saved still open with the old one: change that in Secrets too, or it is asked for after each login.",
      { title: "Your Password", ...on },
    );
}

/** Says what is lost, and asks what becomes of the files; the one place that
 *  removes anybody. */
async function remove(on: On, host: ComputerUsersHost, user: ComputerUser) {
  // Another's folder is closed to everybody but an administrator.
  const held = await host.filesOf(user.name);
  if (!held) return;
  const files = `${held.files.toLocaleString("en")} ${held.files === 1 ? "file" : "files"}`;
  const tick = new Checkbox(`Delete ${files} of theirs too (${byteSize(held.bytes)})`);
  const body = new Box()
    .flexCol()
    .gap(8)
    .w(340)
    .child(
      new Text(
        `${user.label} (${user.name}) cannot log in to this computer any more.${
          held.files
            ? ` Their ${files} in ${held.folder} stay on the disk, where only an administrator can open them.`
            : ""
        }`,
      ),
    );
  if (held.files) body.child(tick);
  const dialog = customDialog({
    ...on,
    title: `Remove ${user.label}?`,
    body,
    okLabel: "Remove",
    cancelLabel: "Cancel",
  });
  if (!(await dialog.result())) return;
  const deleteFiles = held.files > 0 && tick.isChecked();
  const done = await host.remove(user.name, deleteFiles);
  if (done?.keptIn && held.files)
    await alertDialog(`${user.label} was removed. ${files} of theirs are in ${done.keptIn}.`, {
      title: "Users",
      ...on,
    });
}

async function choosePicture(on: On, host: ComputerUsersHost, user: ComputerUser) {
  const path = await openFileDialog({
    title: `A Picture of ${user.label}`,
    fileAccept: "image/*",
    okLabel: "Choose",
    ...on,
  });
  if (!path) return;
  const { blob } = await scaleImage(await readBlob(path), {
    maxDim: PICTURE_SIZE,
    type: "image/png",
  });
  await host.setPicture(user, new Uint8Array(await blob.arrayBuffer()));
}

function usersView(cx: ViewCx): { root: Window } {
  const { window: win } = cx;
  const over = new AbortController();
  onCleanup(() => {
    over.abort();
  });
  const on: On = { parent: win, signal: over.signal };
  const host = computerUsersHost();
  /** Undefined until they are read. */
  const users = signal<readonly ComputerUser[] | null | undefined>(host ? undefined : null);
  if (host)
    onCleanup(
      host.follow((all) => {
        users.set(all);
      }),
    );
  const all = computed(() => users.get() ?? []);
  const picked = signal("");
  const user = computed(
    () =>
      all.get().find(({ name }) => name === picked.get()) ??
      all.get().find(({ isYou }) => isYou) ??
      all.get()[0],
  );

  const busy = signal(false);
  /** Does something about the chosen user, one thing at a time. */
  const act = (work: (host: ComputerUsersHost, user: ComputerUser) => Promise<unknown>) => () => {
    const about = user.get();
    if (!host || !about || busy.get()) return;
    busy.set(true);
    work(host, about)
      .catch((error: unknown) => {
        if (over.signal.aborted) return;
        console.warn("[users]", String(error));
        return alertDialog(errorText(error), { title: "Users", ...on });
      })
      .finally(() => {
        busy.set(false);
      })
      .catch(() => {});
  };
  const idle = computed(() => !busy.get() && Boolean(user.get()));
  const button = (
    label: string,
    work: Parameters<typeof act>[0],
    enabled: () => boolean = () => true,
  ) =>
    new Button(label)
      .minW(0)
      .bindEnabled(computed(() => idle.get() && enabled()))
      .onClick(act(work));

  const list = new ListView<string>()
    .h(112)
    .ariaLabel("Users")
    .bindRows(
      computed(() =>
        all.get().map(({ name, label, isYou, isLoggedIn, isAdministrator }) => ({
          id: name,
          label,
          detail: [
            isYou ? "you" : isLoggedIn ? "logged in" : "",
            isAdministrator ? "administrator" : "",
          ]
            .filter(Boolean)
            .join(", "),
        })),
      ),
    )
    .bindValue(computed(() => user.get()?.name ?? null))
    .onChange((name) => {
      picked.set(String(name));
    });

  const kept = computed(() => {
    const about = user.get();
    return about ? whyNotRemoved(about, all.get()) : null;
  });
  const stays = computed(() => {
    const about = user.get();
    return about ? whyNotDemoted(about, all.get()) : null;
  });
  const administrator = new Checkbox("Administrator: may change this computer for everybody")
    .bindChecked(computed(() => user.get()?.isAdministrator ?? false))
    .bindEnabled(computed(() => idle.get() && stays.get() === null))
    .onChange((checked) => {
      act(async (computer, about) => {
        // It shows what is so until the computer says otherwise.
        administrator.checked(about.isAdministrator);
        await computer.setAdministrator(about.name, checked);
      })();
    });
  const picture = computed(() => user.get()?.picture ?? null);
  const has = computed(() => users.get() !== null);
  return {
    root: win
      .title("Users")
      .flexCol()
      .gap(12)
      .p(12)
      .child(note("The users of this computer cannot be read from here.").bindHidden(has))
      .child(
        new Frame()
          .section("users", "Users")
          .bindVisible(has)
          .child(
            rows(
              list,
              new Box()
                .flexRow()
                .gap(6)
                .child(button("Add…", (computer) => add(on, computer, all.get())))
                .child(
                  button(
                    "Remove…",
                    (computer, about) => remove(on, computer, about),
                    () => kept.get() === null,
                  ),
                ),
              note("")
                .bindText(
                  computed(() => (kept.get() ? `${kept.get() ?? ""} They cannot be removed.` : "")),
                )
                .bindVisible(computed(() => kept.get() !== null && !user.get()?.isYou)),
            ),
          ),
      )
      .child(
        new Frame()
          .section("user", "Chosen User")
          .bindVisible(computed(() => Boolean(user.get())))
          .child(
            rows(
              new Box()
                .flexRow()
                .items("center")
                .gap(10)
                .child(
                  new Image(undefined, "Their picture")
                    .w(48)
                    .h(48)
                    .objectFit("cover")
                    .flexNone()
                    .bindSource(picture)
                    .bindVisible(computed(() => picture.get() !== null)),
                )
                .child(
                  new Icon("user")
                    .size(48)
                    .flexNone()
                    .foreground(fg(0.5))
                    .bindVisible(computed(() => picture.get() === null)),
                )
                .child(
                  new Box()
                    .flexCol()
                    .grow()
                    .minW(0)
                    .child(new Text().size(16).bindText(computed(() => user.get()?.label ?? "")))
                    .child(
                      new Text()
                        .size(14)
                        .foreground(fg(0.65))
                        .bindText(computed(() => `Logs in as ${user.get()?.name ?? ""}`)),
                    ),
                ),
              new Box()
                .flexRow()
                .gap(6)
                .child(
                  button("Password…", (computer, about) => changePassword(on, computer, about)),
                )
                .child(button("Picture…", (computer, about) => choosePicture(on, computer, about)))
                .child(
                  button(
                    "No Picture",
                    (computer, about) => computer.setPicture(about, null),
                    () => picture.get() !== null,
                  ),
                ),
              administrator,
              note("")
                .w(PANEL_WIDTH)
                .bindText(
                  computed(
                    () =>
                      stays.get() ??
                      "Changing others, and who is an administrator, needs an administrator’s password.",
                  ),
                ),
            ),
          ),
      ),
  };
}
