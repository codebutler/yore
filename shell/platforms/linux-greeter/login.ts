// Letting a user in, without a look: who, what is asked of them, what they
// answer, and the session that starts. What is asked is PAM's to say: a
// password, then perhaps a code, or a new password. Its words are shown as
// they are and never read.
import {
  GreetdError,
  type Greetd,
  type GreetdStep,
} from "../../../sdk/platform/native/linux/greetd.ts";
import { signal, type ReadSignal } from "../../../sdk/std/signal.ts";

export interface LoginMessage {
  readonly text: string;
  readonly error: boolean;
}

export interface LoginState {
  /** `nobody` is chosen; the system is being waited for (`asking`); it waits
   *  for the user (`question`); the session is about to start. */
  readonly stage: "nobody" | "asking" | "question" | "starting";
  readonly user: string | null;
  /** What to answer, in the system's words, at `question`. */
  readonly question: { readonly text: string; readonly secret: boolean } | null;
  /** What the system has said on the way, the last login's end included. */
  readonly messages: readonly LoginMessage[];
}

export interface SessionStart {
  readonly command: readonly string[];
  /** `NAME=value` each. */
  readonly environment: readonly string[];
}

export interface Login {
  readonly state: ReadSignal<LoginState>;
  /** Begins to let `user` in, in place of whoever was before. */
  choose(user: string): void;
  answer(text: string): void;
  /** Back to nobody. */
  cancel(): void;
}

const NOBODY: LoginState = { stage: "nobody", user: null, question: null, messages: [] };

export function createLogin(options: {
  readonly greetd: Greetd;
  /** The session to start, asked for when the user is let in. */
  readonly session: (user: string) => SessionStart;
  /** greetd has the session: this program has to end now. */
  readonly started: (user: string) => void;
  /** greetd is gone, or not itself: nobody can be let in from here. */
  readonly broken: (error: unknown) => void;
}): Login {
  const { greetd } = options;
  const state = signal(NOBODY);
  /** Counts the logins begun: what comes of an earlier one is not heard. */
  let turn = 0;
  /** Whether greetd may have a login that is not over: at first one of a login
   *  screen that ended in the middle of it. */
  let open = true;
  let done = false;
  let answered = false;

  const run = (mine: number, ask: () => Promise<GreetdStep>) => {
    ask().then(
      (step) => {
        if (mine === turn) follow(mine, step);
      },
      (error: unknown) => {
        if (error instanceof GreetdError) refused(mine, error);
        else fail(error);
      },
    );
  };
  const fail = (error: unknown) => {
    if (done) return;
    done = true;
    turn++;
    options.broken(error);
  };
  const say = (text: string, error: boolean): readonly LoginMessage[] => {
    const { messages } = state.get();
    return text ? [...messages, { text, error }] : messages;
  };
  const follow = (mine: number, step: GreetdStep) => {
    if (step.kind === "message") {
      state.set({ ...state.get(), messages: say(step.text, step.error) });
      run(mine, () => greetd.answer(null));
      return;
    }
    if (step.kind === "question") {
      const { text, secret } = step;
      state.set({ ...state.get(), stage: "question", question: { text, secret } });
      return;
    }
    const user = state.get().user ?? "";
    state.set({ ...state.get(), stage: "starting", question: null });
    const { command, environment } = options.session(user);
    greetd.start(command, environment).then(() => {
      if (done) return;
      done = true;
      options.started(user);
    }, fail);
  };
  /** Ends what greetd has begun; it takes no other login before. */
  const end = async () => {
    if (!open) return;
    open = false;
    await greetd.cancel().catch((error: unknown) => {
      // It has none any more: that is what was wanted.
      if (!(error instanceof GreetdError)) throw error;
    });
  };
  const begin = (user: string, messages: readonly LoginMessage[]) => {
    const mine = ++turn;
    answered = false;
    state.set({ stage: "asking", user, question: null, messages });
    end().then(() => {
      if (mine !== turn) return;
      open = true;
      run(mine, () => greetd.create(user));
    }, fail);
  };
  const refused = (mine: number, error: GreetdError) => {
    if (mine !== turn) return;
    const { user } = state.get();
    // greetd's own words are PAM's name for the error, or may even hold what
    // was typed; they do not tell a wrong password from a locked account.
    // Asked again at once; one that failed with nothing asked would only fail
    // again, for ever.
    if (user !== null && answered && error.refused)
      begin(user, say("Login failed. Check your password and try again.", true));
    else {
      turn++;
      const next = "Press OK to try again, or Ctrl+Alt+Backspace for a text login.";
      state.set({ ...NOBODY, messages: say(`Login failed. ${next}`, true) });
      end().catch(fail);
    }
  };

  return {
    state,
    choose(user) {
      if (!done && state.get().stage !== "starting") begin(user, []);
    },
    answer(text) {
      if (done || state.get().stage !== "question") return;
      const mine = turn;
      answered = true;
      state.set({ ...state.get(), stage: "asking", question: null, messages: [] });
      run(mine, () => greetd.answer(text));
    },
    cancel() {
      if (done || state.get().stage === "starting") return;
      turn++;
      state.set(NOBODY);
      end().catch(fail);
    },
  };
}
