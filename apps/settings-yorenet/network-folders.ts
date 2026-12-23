// The part of the File Sharing tab for a computer with a file server of its own:
// the shared folders for the other computers on its network, with a name and a
// password, and for the machines it runs.
import { errorText } from "../../sdk/std/errors.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import {
  Box,
  Button,
  Checkbox,
  dangerColor,
  foregroundColor as fg,
  Input,
  Text,
  type Widget,
} from "../../sdk/gui/toolkit.ts";
import { onCleanup } from "../../sdk/gui/view.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { type FolderSharing, SHORTEST_PASSWORD } from "../../sdk/system/folder-sharing.ts";

const hint = (text = "") => new Text(text).size(13).lineHeight(1.35).foreground(fg(0.6));

/** Asks who others are to say they are, until it will do; false when it is not
 *  answered. */
async function askAccount(sharing: FolderSharing, signalled: AbortSignal): Promise<boolean> {
  let user = sharing.read().user ?? "";
  let refused = "";
  for (;;) {
    const name = new Input().placeholder("Name").value(user).wFull();
    const password = new Input().type("password").placeholder("Password").wFull();
    const show = new Checkbox("Show the password").onChange((on) => {
      password.type(on ? "text" : "password");
    });
    const body = new Box()
      .flexCol()
      .gap(6)
      .w(320)
      .child(new Text("Other computers say this name and password to reach the shared folders."))
      .child(new Text("Name").style("caption"))
      .child(name)
      .child(new Text("Password").style("caption"))
      .child(password)
      .child(show)
      .child(
        hint(`${String(SHORTEST_PASSWORD)} letters or more, and not the one you log in with.`),
      );
    if (refused) body.child(new Text(refused).foreground(dangerColor()));
    const dialog = customDialog({
      title: "Name and Password",
      body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      initialFocus: user ? password : name,
      signal: signalled,
    });
    if (!(await dialog.result())) return false;
    user = name.getValue();
    try {
      sharing.setAccount(user, password.getValue());
      return true;
    } catch (error) {
      refused = errorText(error);
    }
  }
}

export function networkFolders(sharing: FolderSharing, computerName: () => string) {
  const state = signal(sharing.read());
  const trouble = signal("");
  /** What the user just asked for, while the system is asked. */
  const asked = signal<{ readonly network?: boolean; readonly machines?: boolean }>({});
  const closed = new AbortController();
  onCleanup(
    sharing.onChange(() => {
      state.set(sharing.read());
    }),
  );
  onCleanup(() => {
    closed.abort();
  });

  const turn = async (which: "network" | "machines", on: boolean) => {
    trouble.set("");
    asked.set({ ...asked.get(), [which]: on });
    try {
      if (which === "machines") await sharing.setMachines(on);
      else {
        if (on && !sharing.read().user && !(await askAccount(sharing, closed.signal))) return;
        await sharing.setNetwork(on);
      }
    } catch (error) {
      trouble.set(errorText(error));
    } finally {
      state.set(sharing.read());
      asked.set({ ...asked.get(), [which]: undefined });
    }
  };
  const isOn = (which: "network" | "machines") =>
    computed(() => asked.get()[which] ?? state.get()[which]);

  const row = (label: string, which: "network" | "machines", says: () => string, end?: Widget) => {
    const box = new Box()
      .flexRow()
      .items("start")
      .gap(8)
      .child(
        new Box()
          .flexCol()
          .grow()
          .minW(0)
          .gap(2)
          .child(
            new Checkbox(label)
              .m(0)
              .bindChecked(isOn(which))
              .bindEnabled(computed(() => asked.get()[which] === undefined))
              .onChange((on) => void turn(which, on)),
          )
          .child(hint().bindText(computed(says)).padL(22)),
      );
    return end ? box.child(end) : box;
  };

  const widget = new Box()
    .flexNone()
    .flexCol()
    .gap(10)
    .padX(14)
    .padB(12)
    .child(new Text("Also share these folders with").style("section").padT(8))
    .child(
      row(
        "Computers on this network",
        "network",
        () => {
          const { network, user, connected } = state.get();
          if (!network) return "Windows, Mac and Linux, with a name and a password.";
          const who = connected.length ? ` Connected: ${connected.join(", ")}.` : "";
          return `As “${computerName()}”, for who says “${user ?? ""}” and the password.${who}`;
        },
        new Button("Password…").flexNone().onClick(() => void askAccount(sharing, closed.signal)),
      ),
    )
    .child(
      row("Machines on this computer", "machines", () =>
        state.get().machines
          ? "Without a password. Old Windows finds it in its network; old Macs see it in the Chooser, only while one of them runs in Machines."
          : "The ones Machines runs, old Windows and old Macs too, without a password.",
      ),
    )
    .child(
      new Text()
        .size(13)
        .foreground(dangerColor())
        .bindText(trouble)
        .bindVisible(computed(() => trouble.get() !== "")),
    );

  return {
    widget,
    /** Whether others may also change what is in `folder`. */
    changeBox: (folder: string) =>
      new Checkbox("Others may change it")
        .m(0)
        .flexNone()
        .size(13)
        .tooltip("Also for other computers and machines, not only for you")
        .bindChecked(computed(() => state.get().change.includes(folder)))
        .onChange((on) => {
          sharing.setChange(folder, on);
        }),
  };
}
