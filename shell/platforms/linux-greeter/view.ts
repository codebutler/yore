// The login screen people see: the dialog of log-on-screen.ts with a name, what
// PAM asks for it, a desktop and a keyboard. What it does is greeter.ts's and
// login.ts's; this shows it.
import {
  computed,
  effect,
  Input,
  Select,
  signal,
  untrack,
  type ReadSignal,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { root } from "../../../sdk/std/signal.ts";
import type { ComputerAction } from "../../../sdk/platform/session.ts";
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import {
  logOnButton,
  logOnField,
  logOnNote,
  logOnOk,
  logOnQuestion,
  logOnRow,
  openLogOnScreen,
} from "../log-on-screen.ts";
import { strangerRow } from "../linux-desktop/stranger-view.ts";
import type { Stranger } from "../linux-desktop/strangers.ts";
import type { Greeter, KeyboardChoice } from "./greeter.ts";

const ACTIONS: readonly (readonly [ComputerAction, string])[] = [
  ["sleep", "Sleep"],
  ["reboot", "Restart"],
  ["shutdown", "Shut Down"],
];

const keyOf = ({ layout, variant }: KeyboardChoice) => `${layout} ${variant}`;
const chooser = (label: string) => logOnField(new Select().ariaLabel(label));

/** Shows it until the returned function runs. */
export function openLoginView(
  environment: UiEnvironment,
  greeter: Greeter,
  /** Keyboards that are not let in yet. */
  strangers: ReadSignal<readonly Stranger[]> = signal([]),
): () => void {
  return root((dispose) => {
    const { login, choices, keyboard, capsLock } = greeter;
    const { state } = login;
    /** What failed that is not the login: a keyboard, going to sleep. */
    const failed = signal("");
    const tell = (error: unknown) => {
      failed.set(error instanceof Error ? error.message : String(error));
    };
    const users = computed(() => choices.get().users);
    const user = computed(() => state.get().user);

    const only = computed(() => {
      const [first, ...more] = users.get() ?? [];
      return first && !more.length ? first.name : null;
    });
    const several = computed(() => (users.get()?.length ?? 0) > 1);
    // One the computer does not list can log in too, so where there is no
    // choice of names there is a field for one, with the only name in it.
    const typedName = logOnField(new Input({ bare: true }).flat()).ariaLabel("User name");
    /** The name put in the field, not typed. */
    let given = "";
    /** Whom the system was last asked for. */
    let tried: string | null = null;
    const give = (name: string) => {
      if (typedName.getValue() !== given) return;
      given = name;
      typedName.value(name);
    };
    const names: readonly Widget[] = [
      logOnRow(
        "User name:",
        chooser("User name")
          .bindEntries(
            computed(() => (users.get() ?? []).map(({ name }) => ({ value: name, label: name }))),
          )
          .bindValue(computed(() => user.get() ?? ""))
          .onChange((name) => {
            login.choose(name);
          }),
      ),
      logOnRow("User name:", typedName),
    ];
    names[0]?.bindVisible(several);
    names[1]?.bindVisible(computed(() => !several.get()));

    const answer = logOnField(new Input({ bare: true }).flat()).type("password");
    /** An answer is being looked at: PAM takes its time over a wrong one. */
    const isChecked = signal(false);
    const isAsked = computed(() => state.get().stage === "question");
    const submit = () => {
      failed.set("");
      const { stage, user: chosen } = state.get();
      // An answer goes to nobody but the one whose name is there.
      const name = several.get() ? chosen : typedName.getValue().trim();
      if (!name) {
        if (!several.get()) typedName.focus();
      } else if (name !== chosen || stage === "nobody") login.choose(name);
      else if (stage === "question") {
        const text = answer.getValue();
        // Nobody means to say nothing to a secret.
        if (!text && state.get().question?.secret) return;
        answer.value("");
        isChecked.set(true);
        login.answer(text);
      }
    };
    const onEnter = ({ key }: { readonly key: string }) => {
      if (key === "Enter") submit();
    };
    answer.onKeyDown((sample) => {
      if (sample.key === "Escape") answer.value("");
      else onEnter(sample);
    });
    typedName.onKeyDown(onEnter);
    // Another name is asked for its password as soon as it is there, not only
    // once one has been typed.
    typedName.onFocusChange((focused) => {
      if (focused) return;
      const name = typedName.getValue().trim();
      if (!name) {
        given = tried ?? only.get() ?? "";
        typedName.value(given);
      } else if (name !== tried) {
        failed.set("");
        login.choose(name);
      }
    });

    /** Changes when a choice is remembered: what it is, the greeter says. */
    const remembered = signal(0);
    const desktops = chooser("Desktop")
      .bindEntries(
        computed(() => choices.get().desktops.map(({ id, name }) => ({ value: id, label: name }))),
      )
      .bindValue(
        computed(() => {
          remembered.get();
          choices.get();
          return greeter.desktopOf(user.get() ?? "").id;
        }),
      )
      .onChange((id) => {
        greeter.setDesktop(user.get() ?? "", id);
        remembered.set(remembered.get() + 1);
      });
    const layouts = computed(() => {
      const all = choices.get().layouts;
      const now = keyboard.get();
      // One the list does not name, as two layouts at once, is still in use.
      return all.some((each) => keyOf(each) === keyOf(now)) || !now.layout
        ? all
        : [{ ...now, name: [now.layout, now.variant].filter(Boolean).join(" ") }, ...all];
    });
    /** Told anew when a choice was turned down. */
    const turnedDown = signal(0);
    const keyboards = chooser("Keyboard")
      .bindEntries(
        computed(() => layouts.get().map((each) => ({ value: keyOf(each), label: each.name }))),
      )
      .bindValue(
        computed(() => {
          turnedDown.get();
          const now = keyboard.get();
          // With none set, it is xkb's own.
          return keyOf(now.layout ? now : { layout: "us", variant: "" });
        }),
      )
      .onChange((key) => {
        const chosen = layouts.get().find((each) => keyOf(each) === key);
        if (!chosen) return;
        failed.set("");
        try {
          greeter.setKeyboard(chosen);
        } catch (error) {
          turnedDown.set(turnedDown.get() + 1);
          tell(error);
        }
      });

    const note = computed(() => {
      const { stage, messages } = state.get();
      if (failed.get()) return { text: failed.get(), error: true };
      const text = messages.map((each) => each.text).join("\n");
      if (text) return { text, error: messages.some((each) => each.error) };
      if (stage === "asking" && isChecked.get()) return { text: "Checking…", error: false };
      return { text: capsLock.get() ? "Caps Lock is on." : "", error: false };
    });
    const screen = openLogOnScreen(environment, {
      title: "Log On to Yore",
      // Under its own menus.
      z: Z_LAYERS.curtain,
      rows: [
        ...names,
        ...logOnQuestion(
          computed(() => state.get().question),
          answer,
        ),
        logOnNote(note),
        strangerRow(strangers),
        logOnRow("Desktop:", desktops),
        logOnRow("Keyboard:", keyboards).bindVisible(computed(() => layouts.get().length > 0)),
      ],
      actions: ACTIONS.map(([action, label]) =>
        logOnButton(label)
          .bindVisible(computed(() => choices.get().actions.includes(action)))
          .onClick(() => {
            greeter.act(action).catch(tell);
          }),
      ),
      ok: logOnOk().onClick(submit),
    });

    // Who logged in last, or the first there is.
    effect(() => {
      const all = users.get();
      if (!all) return;
      const last = all.find((each) => each.name === greeter.lastUser) ?? all[0];
      give(last ? (only.get() ?? "") : (greeter.lastUser ?? ""));
      untrack(() => {
        if (!last) typedName.focus();
        else if (state.get().stage === "nobody") {
          // Not while another name is typed.
          if (several.get() || typedName.getValue() === last.name) login.choose(last.name);
        }
      });
    });
    let asked: object | null = null;
    effect(() => {
      const { stage, user: chosen, question } = state.get();
      if (chosen) tried = chosen;
      if (stage !== "asking") isChecked.set(false);
      answer.readOnly(!isAsked.get());
      if (stage === "starting") screen.hideDialog();
      if (!question || question === asked) return;
      asked = question;
      // What was typed was for another question.
      answer.value("").type(question.secret ? "password" : "text");
      answer.ariaLabel(question.text.trim() || "Password").focus();
    });
    return () => {
      screen.close();
      dispose();
    };
  });
}
