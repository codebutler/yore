// The Bring a Profile panel: an archive a browser exported, what of it to
// bring, and what became of it.
import { computed } from "../../sdk/std/signal.ts";
import {
  Box,
  Button,
  Checkbox,
  Frame,
  Input,
  Progress,
  Text,
  accentColor as accent,
  dangerColor as danger,
  each,
  foregroundColor as fg,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { confirmDialog, openFileDialog } from "../../sdk/system/dialog.ts";
import { describeContents, type createProfileImport } from "./profile-import.ts";

const line = () => new Text().size(13).lineHeight(1.4).foreground(fg(0.85));
const hint = (text: string) => line().foreground(fg(0.55)).text(text);

export function buildProfileImportPanel(
  profile: ReturnType<typeof createProfileImport>,
  window: Window,
): Frame {
  const { stage, contents, report, owner } = profile;
  const isOpen = computed(() => stage.get() === "open" || stage.get() === "bringing");
  const idle = computed(() => stage.get() === "open");
  const said = computed(() => {
    const held = contents.get();
    return held ? describeContents(held) : null;
  });

  async function choose(): Promise<void> {
    const path = await openFileDialog({
      title: "Choose a Profile",
      fileAccept: ".yoreprofile",
      okLabel: "Choose",
      parent: window,
    });
    if (path) await profile.open(path);
  }

  /** Whom mail and messages reach is no small thing: it is asked by itself. */
  async function bring(): Promise<void> {
    const who = profile.beThem.get() ? owner.get() : null;
    if (who && !who.isOurs) {
      const name = who.screenName ?? "somebody without a name";
      const sure = await confirmDialog(
        `Be ${name} (${who.pubkey.slice(0, 12)}…) on this computer?\n\nOnly do this if the profile is yours. Whoever gave it to you may be ${name} too.`,
        { title: "Change Who You Are", okLabel: `Be ${name}`, parent: window },
      );
      if (!sure) return;
    }
    await profile.bring(await askAboutBuddies());
  }

  /** A buddy may see more of the user than others do. */
  async function askAboutBuddies(): Promise<boolean> {
    const names = contents.get()?.buddies ?? [];
    if (!profile.apps.get() || profile.isOwn.get() || !names.length) return false;
    const shown = names.slice(0, 30).join("\n");
    const more = names.length > 30 ? `\nand ${String(names.length - 30)} others` : "";
    return confirmDialog(
      `Add this profile’s buddies? Buddies can see when you are free.\n\n${shown}${more}`,
      {
        title: "Add Buddies",
        okLabel: "Add",
        cancelLabel: "Don’t Add",
        defaultButton: "cancel",
        parent: window,
      },
    );
  }

  const check = (
    state: typeof profile.documents,
    label: () => string,
    set = (on: boolean): void => {
      state.set(on);
    },
  ) => {
    const box = new Checkbox().bindChecked(state).bindEnabled(idle);
    box.onChange(set);
    return box.bindText(computed(label));
  };

  const passphrase = new Input()
    .password()
    .size(14)
    .grow()
    .minW(0)
    .placeholder("Passphrase")
    .spellcheck(false)
    .bindEnabled(idle)
    .bindValue(profile.passphrase)
    .onInput((value) => {
      profile.setPassphrase(value);
    });

  const identity = new Box()
    .flexCol()
    .gap(4)
    .child(
      new Box()
        .flexRow()
        .gap(6)
        .bindVisible(computed(() => contents.get()?.signed !== "user"))
        .child(passphrase)
        .child(
          new Button()
            .text("Show Whose")
            .flexNone()
            .bindEnabled(computed(() => idle.get() && !profile.checking.get()))
            .onClick(() => void profile.unlock()),
        ),
    )
    .child(
      line().bindText(
        computed(() => {
          const who = owner.get();
          const signed = contents.get()?.signed;
          if (signed === "user") return "Signed by you";
          if (!who) return signed === "nobody" ? "Not signed" : "Not signed by you";
          const name = `${who.screenName ?? "Somebody without a name"} (${who.pubkey.slice(0, 12)}…)`;
          const proof = signed === "nobody" ? ", not signed" : "";
          return who.isOurs ? `${name}: you${proof}` : `${name}: not you${proof}`;
        }),
      ),
    );

  const choices = new Box()
    .flexCol()
    .gap(6)
    .padX(10)
    .bindVisible(isOpen)
    .child(line().bindText(computed(() => said.get()?.from ?? "")))
    .child(check(profile.documents, () => said.get()?.documents ?? ""))
    .child(check(profile.apps, () => said.get()?.apps ?? ""))
    .child(
      new Box()
        .padL(20)
        .bindVisible(profile.apps)
        .child(check(profile.keepOurs, () => "Where they differ, keep this computer’s")),
    )
    .child(identity)
    .child(
      check(
        profile.beThem,
        () => "Be its user on this computer",
        (on) => {
          profile.setBeThem(on);
        },
      ).bindVisible(computed(() => owner.get() !== null && !owner.get()?.isOurs)),
    )
    .child(
      new Box()
        .flexCol()
        .gap(2)
        .padL(20)
        .bindVisible(profile.canTakeLetters)
        .child(
          check(
            profile.letters,
            () => "Also bring its letters, contacts, chats, calendars and posts",
          ),
        )
        .child(hint("Someone may have changed this archive.").padL(20)),
    )
    .child(
      new Box().flexRow().child(
        new Button()
          .tint()
          .text("Bring It")
          .bindEnabled(profile.canBring)
          .onClick(() => void bring()),
      ),
    );

  const section = (title: string, lines: () => readonly string[]) =>
    new Box()
      .flexCol()
      .gap(2)
      .bindVisible(computed(() => lines().length > 0))
      .child(new Text(title).style("section"))
      .child(
        each(computed(lines), (said) => line().selectable().text(said))
          .flexCol()
          .gap(2),
      );
  const restart = () =>
    new Button()
      .tint()
      .text("Restart Yore")
      .onClick(() => void profile.restart());
  const done = new Box()
    .flexCol()
    .gap(8)
    .padX(10)
    .bindVisible(computed(() => stage.get() === "done"))
    .child(section("Brought", () => report.get()?.brought ?? []))
    .child(section("Put Beside", () => report.get()?.beside ?? []))
    .child(section("Not Brought", () => report.get()?.left ?? []))
    .child(
      new Box()
        .flexRow()
        .gap(8)
        .align("center")
        .bindVisible(computed(() => report.get()?.needsRestart === true))
        .child(restart()),
    );

  const earlier = new Box()
    .flexCol()
    .gap(4)
    .padX(10)
    .bindVisible(computed(() => profile.earlier.get().length > 0))
    .child(new Text("Who You Were Before").style("section"))
    .child(
      each(profile.earlier, (one) =>
        new Box()
          .flexRow()
          .gap(8)
          .align("center")
          .child(
            line()
              .grow()
              .minW(0)
              .ellipsis()
              .text(`${one.screenName ?? "No name"} (${one.pubkey.slice(0, 12)}…)`),
          )
          .child(
            new Button()
              .text("Be Again…")
              .flexNone()
              .onClick(() => {
                void (async () => {
                  const sure = await confirmDialog(
                    `Be ${one.screenName ?? "this user"} again? Yore restarts, and unsaved changes will be lost.`,
                    {
                      title: "Change Who You Are",
                      okLabel: "Restart Yore",
                      defaultButton: "cancel",
                      parent: window,
                    },
                  );
                  if (sure && (await profile.useAgain(one.pubkey))) await profile.restart();
                })();
              }),
          ),
      )
        .flexCol()
        .gap(4),
    );

  const panel = new Frame("Bring a Profile").look("panel").padX(0).padB(8).gap(8);
  panel.titleWidget?.padX(10);
  return panel
    .child(
      new Box()
        .flexRow()
        .padX(10)
        .child(
          new Button()
            .text("Choose a Profile…")
            .bindEnabled(computed(() => stage.get() !== "reading" && stage.get() !== "bringing"))
            .onClick(() => void choose()),
        ),
    )
    .child(
      new Box()
        .flexCol()
        .gap(4)
        .padX(10)
        .bindVisible(computed(() => stage.get() === "reading" || stage.get() === "bringing"))
        .child(
          new Progress()
            .wFull()
            .bindValue(computed(() => Math.round((profile.progress.get()?.fraction ?? 0) * 100))),
        )
        .child(
          line()
            .foreground(accent(0.9))
            .bindText(computed(() => profile.progress.get()?.step ?? "Reading the archive…")),
        ),
    )
    .child(
      line()
        .padX(10)
        .foreground(danger(0.95))
        .bindText(computed(() => profile.error.get() ?? ""))
        .bindVisible(computed(() => profile.error.get() !== null)),
    )
    .child(choices)
    .child(done)
    .child(earlier);
}
