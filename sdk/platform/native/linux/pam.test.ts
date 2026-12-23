import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPassword } from "./pam.ts";

function helper(script: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "yore-pam-")), "helper");
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}
const ASK = "echo 'PAM_PROMPT_ECHO_OFF Password: '; read -r given";
const check = (script: string, password: string) =>
  checkPassword(helper(script), password, { signal: new AbortController().signal });

test("the helper says whether the password is right", async () => {
  const script = `${ASK}; [ "$given" = "open sesame" ] && echo SUCCESS || echo FAILURE`;
  expect(await check(script, "open sesame")).toEqual({ right: true });
  expect(await check(script, "nope")).toEqual({ right: false });
});

test("what the system says of a refusal is kept", async () => {
  expect(
    await check(`${ASK}; echo 'PAM_ERROR_MSG Locked for 10 minutes'; echo FAILURE`, "x"),
  ).toEqual({ right: false, message: "Locked for 10 minutes" });
});

test("a helper that dies, asks twice or is not there lets nobody in", async () => {
  expect(await check("exit 0", "x")).toEqual({ right: false });
  expect(await check(`${ASK}; printf SUCCESS`, "x")).toEqual({ right: false });
  expect(await check(`${ASK}; ${ASK}; echo SUCCESS`, "x").catch(() => "refused")).toBe("refused");
  expect(await check(`${ASK}; echo SUCCESS`, "x\nSUCCESS").catch(() => "refused")).toBe("refused");
  const gone = checkPassword("/nonexistent/helper", "x", { signal: new AbortController().signal });
  expect(await gone.catch(() => "refused")).toBe("refused");
});

test("what else the system asks and says goes to the user", async () => {
  const heard: string[] = [];
  const more = (password: string, ...answers: string[]) =>
    checkPassword(
      helper(
        `echo 'PAM_TEXT_INFO Place your finger'; ${ASK}; echo 'PAM_PROMPT_ECHO_ON Code: '; read -r code; [ "$given$code" = "sesame7" ] && echo SUCCESS || echo FAILURE`,
      ),
      password,
      {
        signal: new AbortController().signal,
        ask(question, secret) {
          heard.push(`${question} ${secret ? "secret" : "plain"}`);
          return Promise.resolve(answers.shift() ?? null);
        },
        say: (message) => void heard.push(message),
      },
    );
  expect(await more("sesame", "7")).toEqual({ right: true });
  expect(heard).toEqual(["Place your finger", "Code: plain"]);
  heard.length = 0;
  // Nothing was typed: the password is asked for only now.
  expect(await more("", "sesame", "7")).toEqual({ right: true });
  expect(heard).toEqual(["Place your finger", "Password: secret", "Code: plain"]);
});
