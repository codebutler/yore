import { expect, test } from "bun:test";
import {
  GreetdError,
  type Greetd,
  type GreetdStep,
} from "../../../sdk/platform/native/linux/greetd.ts";
import { createLogin } from "./login.ts";

const password: GreetdStep = { kind: "question", text: "Password: ", secret: true };
const wrong = () => new GreetdError("AUTH_ERR", true);

/** greetd with PAM as `script`: what comes of each create and answer. It minds
 *  its own rule: one login at a time. */
function setUp(script: readonly (GreetdStep | Error | Promise<GreetdStep>)[]) {
  const said: string[] = [];
  const rest = [...script];
  // As a login screen that ended in the middle of a login left it.
  let open = true;
  const next = () => {
    const step = rest.shift() ?? new Error("greetd is gone");
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  const greetd: Greetd = {
    create(user) {
      said.push(`create ${user}`);
      if (open) return Promise.reject(new GreetdError("a session is already being created", false));
      open = true;
      return next();
    },
    answer(answer) {
      said.push(`answer ${String(answer)}`);
      return next();
    },
    start(command, environment) {
      said.push(`start ${[...command, ...environment].join(" ")}`);
      return Promise.resolve();
    },
    cancel() {
      if (said.length) said.push("cancel");
      open = false;
      return Promise.resolve();
    },
    close() {},
  };
  const login = createLogin({
    greetd,
    session: (user) => ({ command: ["yore-session"], environment: [`FOR=${user}`] }),
    started: (user) => said.push(`started ${user}`),
    broken: (error) => said.push(String(error)),
  });
  return { login, said, now: () => login.state.get() };
}
const settle = () => Bun.sleep(1);

test("a password lets the user in, and the session starts once", async () => {
  const { login, said, now } = setUp([password, { kind: "ready" }]);
  login.choose("ada");
  expect(now().stage).toBe("asking");
  await settle();
  expect(now()).toMatchObject({
    stage: "question",
    user: "ada",
    question: { text: "Password: ", secret: true },
  });
  login.answer("pw");
  login.answer("pw");
  await settle();
  login.choose("eve");
  login.cancel();
  await settle();
  expect(said).toEqual(["create ada", "answer pw", "start yore-session FOR=ada", "started ada"]);
});

test("a wrong password is said, and asked for again", async () => {
  const { login, said, now } = setUp([
    password,
    { kind: "message", text: "2 tries left", error: true },
    wrong(),
    password,
  ]);
  login.choose("ada");
  await settle();
  login.answer("no");
  await settle();
  expect(now()).toMatchObject({
    stage: "question",
    user: "ada",
    messages: [
      { text: "2 tries left", error: true },
      { text: "Login failed. Check your password and try again.", error: true },
    ],
  });
  expect(said).toEqual(["create ada", "answer no", "answer null", "cancel", "create ada"]);
  // Nothing typed stays anywhere.
  expect(JSON.stringify(now())).not.toContain('"no"');
});

test("an old password is changed on the way, question by question", async () => {
  const ask = (text: string): GreetdStep => ({ kind: "question", text, secret: true });
  const { login, said, now } = setUp([
    password,
    { kind: "message", text: "Your password has expired.", error: false },
    ask("New password: "),
    ask("Retype new password: "),
    { kind: "ready" },
  ]);
  login.choose("ada");
  await settle();
  login.answer("old");
  await settle();
  expect(now()).toMatchObject({
    question: { text: "New password: " },
    messages: [{ text: "Your password has expired.", error: false }],
  });
  login.answer("new");
  await settle();
  expect(now().question?.text).toBe("Retype new password: ");
  login.answer("new");
  await settle();
  expect(said.at(-1)).toBe("started ada");
});

test("a login that fails with nothing asked is not tried for ever", async () => {
  const { login, said, now } = setUp([wrong()]);
  login.choose("locked");
  await settle();
  expect(now()).toMatchObject({ stage: "nobody", user: null });
  expect(now().messages).toHaveLength(1);
  expect(now().messages[0]?.text).toContain("Ctrl+Alt+Backspace");
  expect(said).toEqual(["create locked", "cancel"]);
});

test("another user takes the first one's place, whatever still comes of that", async () => {
  let late = (_step: GreetdStep) => {};
  const slow = new Promise<GreetdStep>((resolve) => {
    late = resolve;
  });
  const { login, said, now } = setUp([slow, password]);
  login.choose("ada");
  await settle();
  login.choose("eve");
  late({ kind: "ready" });
  await settle();
  expect(now()).toMatchObject({ stage: "question", user: "eve" });
  login.cancel();
  await settle();
  expect(now()).toMatchObject({ stage: "nobody", user: null, question: null });
  expect(said).toEqual(["create ada", "cancel", "create eve", "cancel"]);
});

test("a greetd that is gone is told once: nobody gets in here any more", async () => {
  const { login, said } = setUp([password]);
  login.choose("ada");
  await settle();
  login.answer("pw");
  await settle();
  login.choose("eve");
  await settle();
  expect(said).toEqual(["create ada", "answer pw", "Error: greetd is gone"]);
});
