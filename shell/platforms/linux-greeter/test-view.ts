// A plain view of the login screen, to try its workings with: every part of it
// in toolkit widgets as they are. The one people will see replaces it.
import type { UiEnvironment } from "../../../sdk/platform/ui-environment.ts";
import {
  Box,
  Button,
  Color,
  computed,
  each,
  effect,
  foregroundColor as fg,
  Input,
  Surface,
  Text,
} from "../../../sdk/gui/toolkit.ts";
import { Z_LAYERS } from "../../../sdk/platform/z-bands.ts";
import { root, signal } from "../../../sdk/std/signal.ts";
import type { Greeter } from "./greeter.ts";

const ACTIONS = { shutdown: "Shut Down", reboot: "Restart", sleep: "Sleep" } as const;

const row = () => new Box().flexRow().items("center").gap(8);
const label = (text: string) => new Text(text).w(90).foreground(fg(0.7));

/** Shows it until the returned function runs. */
export function openTestView(environment: UiEnvironment, greeter: Greeter): () => void {
  return root((dispose) => {
    const { login, choices } = greeter;
    const said = signal("");
    const state = login.state;
    const name = new Input().value(greeter.lastUser ?? "").w(220);
    const answer = new Input().w(220);
    const next = <T extends { readonly id: string }>(all: readonly T[], id: string) =>
      all[(all.findIndex((each) => each.id === id) + 1) % all.length];
    /** Counts the choices made: what they are is the greeter's to say. */
    const chosen = signal(0);
    const desktop = computed(() => {
      chosen.get();
      return greeter.desktopOf(state.get().user ?? "");
    });
    const layout = new Input().value(greeter.keyboard.layout).w(80);
    const variant = new Input().value(greeter.keyboard.variant).w(130);
    const failed = (error: unknown) => {
      said.set(error instanceof Error ? error.message : String(error));
    };
    const panel = new Box()
      .flexCol()
      .gap(12)
      .p(24)
      .w(560)
      .background(Color.window)
      .children([
        new Text("Yore login (test view)").style("heading2"),
        row().children([
          label("User"),
          name.onKeyDown(({ key }) => {
            if (key === "Enter") login.choose(name.getValue().trim());
          }),
          new Button("Next").onClick(() => {
            login.choose(name.getValue().trim());
          }),
        ]),
        each(
          computed(() => [...choices.get().users]),
          (user) =>
            new Button(user.label).onClick(() => {
              name.value(user.name);
              login.choose(user.name);
            }),
          row().wrap(),
        ),
        new Text().bindText(
          computed(() =>
            state
              .get()
              .messages.map((each) => each.text)
              .join("\n"),
          ),
        ),
        row()
          .bindVisible(computed(() => state.get().stage === "question"))
          .children([
            new Text().w(90).bindText(computed(() => state.get().question?.text ?? "")),
            answer.onKeyDown(({ key }) => {
              if (key !== "Enter") return;
              const text = answer.getValue();
              answer.value("");
              login.answer(text);
            }),
            new Button("Cancel").onClick(() => {
              login.cancel();
            }),
          ]),
        new Text().bindText(computed(() => `It is at: ${state.get().stage}`)),
        row().children([
          label("Desktop"),
          new Button().bindText(computed(() => desktop.get().name)).onClick(() => {
            const after = next(choices.get().desktops, desktop.get().id);
            if (after) greeter.setDesktop(state.get().user ?? "", after.id);
            chosen.set(chosen.get() + 1);
          }),
        ]),
        row().children([
          label("Keyboard"),
          layout,
          variant,
          new Button("Use").onClick(() => {
            try {
              greeter.setKeyboard({ layout: layout.getValue(), variant: variant.getValue() });
            } catch (error) {
              failed(error);
            }
          }),
        ]),
        each(
          computed(() => [...choices.get().actions]),
          (action) =>
            new Button(ACTIONS[action]).onClick(() => {
              greeter.act(action).catch(failed);
            }),
        ),
        new Button("Log In in Text").onClick(() => {
          greeter.leaveForText();
        }),
        new Text().foreground(fg(0.7)).bindText(said),
      ]);
    const screen = new Surface({ shadow: false })
      .fixed()
      .left(0)
      .top(0)
      .right(0)
      .bottom(0)
      .z(Z_LAYERS.lock)
      .background(Color.background)
      .foreground(fg())
      .uiFont()
      .child(new Box().fill().flexCol().items("center").justify("center").child(panel));
    screen.open(environment);
    name.focus();
    const stop = effect(() => {
      const { stage, question } = state.get();
      if (stage !== "question") return;
      answer.type(question?.secret ? "password" : "text").value("");
      answer.focus();
    });
    return () => {
      stop();
      screen.close();
      dispose();
    };
  });
}
