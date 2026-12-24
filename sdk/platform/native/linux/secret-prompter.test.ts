import { expect, test } from "bun:test";
import type { DBusCall, DBusConnection, DBusInterface, DBusMatch } from "./dbus/connection.ts";
import type { DBusMessage } from "./dbus/wire.ts";
import { Variant, type DBusValue } from "./dbus/wire.ts";
import { beginAgreement, readExchange, unseal, writeExchange } from "./secret-exchange.ts";
import {
  serveSecretPrompter,
  type SecretAnswer,
  type SecretAsker,
  type SecretQuestion,
} from "./secret-prompter.ts";
import { createTurns } from "./turns.ts";

const settle = () => Bun.sleep(1);

const text = (value: DBusValue | undefined) => (typeof value === "string" ? value : "");

/** The desktop's side, a bus, and the programs that ask over it. */
async function prompter(options: { idleMs?: number; owned?: boolean } = {}) {
  let served: readonly DBusInterface[] = [];
  let gone: (message: DBusMessage) => void = () => {};
  const heard = new Map<string, (member: string, body: readonly DBusValue[]) => void>();
  const bus = {
    call({ destination, path, member, body = [] }: DBusCall) {
      const callback = heard.get(`${destination} ${path}`);
      if (!callback) return Promise.reject(new Error("nobody there"));
      callback(member, body);
      return Promise.resolve([]);
    },
    serve(_path: string, interfaces: readonly DBusInterface[]) {
      served = interfaces;
      return () => {
        served = [];
      };
    },
    subscribe(_match: DBusMatch, listener: (message: DBusMessage) => void) {
      gone = listener;
      return () => {};
    },
    own: () => Promise.resolve(options.owned !== false),
    disown: () => {},
  } as unknown as DBusConnection;
  const questions: SecretQuestion[] = [];
  const signals: AbortSignal[] = [];
  const answers: ((answer: SecretAnswer | null) => void)[] = [];
  const askers = new Map<string, SecretAsker>([
    [":1.7", { keyring: true, program: "/usr/lib/keeper", process: "7@1" }],
  ]);
  const turns = createTurns();
  const stop = await serveSecretPrompter(bus, {
    turns,
    ask(question, signal) {
      questions.push(question);
      signals.push(signal);
      return new Promise((resolve) => answers.push(resolve));
    },
    identify: (sender) =>
      Promise.resolve(
        askers.get(sender) ?? { keyring: false, program: "/usr/bin/other", process: "9@1" },
      ),
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
  });

  /** A program that asks as gcr's and oo7's do. */
  const program = (sender = ":1.7", path = "/p1") => {
    const agreement = beginAgreement("modp1536");
    const said: string[] = [];
    const changes: DBusValue[] = [];
    heard.set(`${sender} ${path}`, (member, [reply, changed, exchange]) => {
      if (member !== "PromptReady") {
        said.push(member);
        return;
      }
      const theirs = readExchange(text(exchange));
      if (!theirs) throw new Error("no exchange");
      if (changed instanceof Map && changed.size) changes.push(changed);
      const password =
        theirs.sealed &&
        new TextDecoder().decode(unseal(agreement.agree(theirs.publicKey), theirs.sealed));
      said.push(password === undefined ? `ready ${text(reply)}` : `${text(reply)} ${password}`);
    });
    const call = (member: string, args: readonly DBusValue[], from = sender) => {
      try {
        void served[0]?.methods?.[member]?.call([path, ...args], { sender: from } as DBusMessage);
        return "ok";
      } catch (error) {
        return (error as { code?: string }).code?.split(".").at(-1) ?? String(error);
      }
    };
    return {
      said,
      changes,
      begin: () => call("BeginPrompting", []),
      stop: (from?: string) => call("StopPrompting", [], from),
      ask: (
        kind: string,
        properties: Record<string, DBusValue> = {},
        exchange = writeExchange(agreement.publicKey),
        from?: string,
      ) =>
        call(
          "PerformPrompt",
          [
            kind,
            new Map(
              Object.entries(properties).map(([name, value]) => [
                name,
                new Variant(typeof value === "boolean" ? "b" : "s", value),
              ]),
            ),
            exchange,
          ],
          from,
        ),
      leave() {
        heard.delete(`${sender} ${path}`);
        gone({ body: [sender, sender, ""] } as unknown as DBusMessage);
      },
    };
  };
  const answer = async (given: SecretAnswer | string | null) => {
    await settle();
    answers.shift()?.(
      typeof given === "string"
        ? { password: new TextEncoder().encode(given), chosen: false }
        : given,
    );
    await settle();
  };
  return { program, answer, askers, questions, signals, turns, stop };
}

test("a wrong password is asked for again, with what the program says of it", async () => {
  const it = await prompter();
  const keyring = it.program();
  expect(keyring.begin()).toBe("ok");
  await settle();
  expect(keyring.said).toEqual(["ready "]);
  expect(
    keyring.ask("password", {
      title: "Unlock Keyring",
      message: "Authentication required",
      "continue-label": "_Unlock",
      "cancel-label": "Cancel",
    }),
  ).toBe("ok");
  await it.answer("wrong");
  expect(keyring.said.at(-1)).toBe("yes wrong");
  // Only what is new is said again.
  expect(keyring.ask("password", { warning: "It was not right" })).toBe("ok");
  await it.answer("rîght €");
  expect(keyring.said.at(-1)).toBe("yes rîght €");
  expect(keyring.stop()).toBe("ok");
  expect(keyring.said.at(-1)).toBe("PromptDone");
  expect(it.questions).toHaveLength(2);
  expect(it.questions[0]).toEqual({
    kind: "password",
    title: "Unlock Keyring",
    message: "Authentication required",
    description: "",
    warning: "",
    choosing: false,
    choice: "",
    chosen: false,
    continueLabel: "Unlock",
    cancelLabel: "Cancel",
    asker: { keyring: true, program: "/usr/lib/keeper", process: "7@1" },
  });
  expect(it.questions[1]).toMatchObject({ title: "Unlock Keyring", warning: "It was not right" });
});

test("no says nothing of a password, and a confirmation neither", async () => {
  const it = await prompter();
  const keyring = it.program();
  keyring.begin();
  await settle();
  keyring.ask("password", { "password-new": true });
  await it.answer(null);
  expect(keyring.said.at(-1)).toBe("ready no");
  keyring.ask("confirm");
  await it.answer("typed all the same");
  expect(keyring.said.at(-1)).toBe("ready yes");
  expect(it.questions.map(({ kind, choosing }) => [kind, choosing])).toEqual([
    ["password", true],
    ["confirm", false],
  ]);
});

test("a ticked box is told, in a variant of its own", async () => {
  const it = await prompter();
  const keyring = it.program();
  keyring.begin();
  await settle();
  keyring.ask("password", {
    "choice-label": "Remember",
    "choice-chosen": new Variant("b", false),
  });
  await it.answer({ password: new TextEncoder().encode("x"), chosen: true });
  expect(it.questions[0]).toMatchObject({ choice: "Remember", chosen: false });
  expect(keyring.changes).toEqual([
    new Map([["choice-chosen", new Variant("v", new Variant("b", true))]]),
  ]);
  keyring.ask("password");
  await settle();
  expect(it.questions[1]?.chosen).toBe(true);
});

test("the second waits until the first is done with, and so does everyone's turn", async () => {
  const it = await prompter();
  const first = it.program();
  const second = it.program(":1.9", "/p1");
  first.begin();
  second.begin();
  await settle();
  expect(second.said).toEqual([]);
  expect(second.ask("password")).toBe("Failed");
  first.ask("password");
  let polkit = false;
  void it.turns().then(() => (polkit = true));
  await it.answer("a");
  expect(second.said).toEqual([]);
  first.stop();
  await settle();
  expect(second.said).toEqual(["ready "]);
  second.ask("password");
  await settle();
  expect(it.questions[1]?.asker).toMatchObject({ keyring: false, program: "/usr/bin/other" });
  expect(polkit).toBe(false);
  second.stop();
  await settle();
  expect(polkit).toBe(true);
  // Its question went with it.
  expect(it.signals[1]?.aborted).toBe(true);
});

test("one that gives up while it waits is not asked for", async () => {
  const it = await prompter();
  const first = it.program();
  const second = it.program(":1.9");
  const third = it.program(":1.9", "/p2");
  for (const each of [first, second, third]) each.begin();
  await settle();
  expect(second.stop()).toBe("ok");
  first.stop();
  await settle();
  expect(second.said).toEqual(["PromptDone"]);
  expect(third.said).toEqual(["ready "]);
});

test("a program that is gone takes its question with it", async () => {
  const it = await prompter();
  const first = it.program();
  const second = it.program(":1.9");
  first.begin();
  second.begin();
  await settle();
  first.ask("password");
  await settle();
  first.leave();
  await settle();
  expect(it.signals[0]?.aborted).toBe(true);
  expect(first.said).toEqual(["ready "]);
  expect(second.said).toEqual(["ready "]);
});

test("one that begins and asks nothing does not hold up the others", async () => {
  const it = await prompter({ idleMs: 20 });
  const first = it.program();
  const second = it.program(":1.9");
  first.begin();
  second.begin();
  await Bun.sleep(35);
  expect(first.said).toEqual(["ready ", "PromptDone"]);
  expect(second.said[0]).toBe("ready ");
});

test("another program cannot ask, stop or hear in its place", async () => {
  const it = await prompter();
  const keyring = it.program();
  keyring.begin();
  await settle();
  expect(keyring.ask("password", {}, undefined, ":1.9")).toBe("Failed");
  keyring.ask("password");
  expect(keyring.stop(":1.9")).toBe("Failed");
  const thief = it.program(":1.9");
  await it.answer("secret");
  expect(keyring.said.at(-1)).toBe("yes secret");
  expect(thief.said).toEqual([]);
});

test("what makes no sense is refused, and leaves the turn as it was", async () => {
  const it = await prompter();
  const keyring = it.program();
  expect(keyring.ask("password")).toBe("Failed");
  expect(keyring.begin()).toBe("ok");
  expect(keyring.begin()).toBe("Failed");
  await settle();
  expect(keyring.ask("password", {}, "")).toBe("InvalidArgs");
  expect(keyring.ask("password", {}, "[sx-aes-1]\npublic=AQ==\n")).toBe("InvalidArgs");
  expect(keyring.ask("pin")).toBe("InvalidArgs");
  expect(it.questions).toEqual([]);
  expect(keyring.ask("password")).toBe("ok");
  expect(keyring.ask("password")).toBe("Failed");
});

test("another desktop's prompter is left its name", async () => {
  const refused = await prompter({ owned: false }).then(() => "", String);
  expect(refused).toContain("Another program answers");
});

test("the desktop ending ends its questions", async () => {
  const it = await prompter();
  const keyring = it.program();
  keyring.begin();
  await settle();
  keyring.ask("password");
  await settle();
  it.stop();
  expect(it.signals[0]?.aborted).toBe(true);
  expect(keyring.said.at(-1)).toBe("PromptDone");
});

test("a password for the keyring goes to nobody who is not it any more", async () => {
  for (const now of [
    { keyring: false, program: "/usr/lib/keeper", process: "7@1" },
    { keyring: true, program: "/usr/lib/keeper", process: "7@2" },
  ]) {
    const it = await prompter();
    const keyring = it.program();
    keyring.begin();
    await settle();
    keyring.ask("password");
    await settle();
    it.askers.set(":1.7", now);
    await it.answer("secret");
    expect(keyring.said).toEqual(["ready ", "PromptDone"]);
  }
});

test("a caller's words are short lines that hide nothing around them", async () => {
  const it = await prompter();
  const other = it.program(":1.9");
  other.begin();
  await settle();
  other.ask("password", {
    title: "Unlock\nKeyring\u202e",
    message: `${"\n".repeat(5000)}now`,
    description: "\n \n".repeat(5000) + "x".repeat(5000),
    warning: "a\u0007b\u2066c",
    "choice-label": "y".repeat(500),
    "continue-label": "_".repeat(3) + "z".repeat(100),
  });
  await settle();
  const [question] = it.questions;
  if (!question) throw new Error("not asked");
  const { title, message, description, warning, choice, continueLabel } = question;
  expect([title, warning]).toEqual(["Unlock Keyring", "a bc"]);
  // What comes after more blanks than any text has is left out with them.
  expect(message).toBe("");
  expect(description).toBe("");
  expect(choice.length).toBe(81);
  expect(continueLabel.length).toBeLessThan(26);
});
