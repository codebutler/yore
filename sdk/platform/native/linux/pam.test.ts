import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPassword, uncounted } from "./pam.ts";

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

test("an account that is locked is said to be, and for how long", async () => {
  const locked = "echo 'PAM_TEXT_INFO The account is locked due to 3 failed logins.'";
  const left = (time: string) => `echo 'PAM_TEXT_INFO (${time} left to unlock)'`;
  const message = async (...lines: string[]) =>
    (await check([...lines, ASK, "echo FAILURE"].join("; "), "x")).message;
  expect(await message(locked, left("10 minutes"))).toBe(
    "Too many wrong passwords. Try again in 10 minutes.",
  );
  expect(await message(locked, left("1 minute"))).toBe(
    "Too many wrong passwords. Try again in a minute.",
  );
  expect(await message(locked)).toBe("Too many wrong passwords. This account is locked.");
});

test("a question that is no login says so to the helper, and the lock screen does not", async () => {
  const which = helper(`${ASK}; echo "PAM_TEXT_INFO [$*]"; echo FAILURE`);
  const { signal } = new AbortController();
  expect((await checkPassword(uncounted(which), "x", { signal })).message).toBe("[check]");
  expect((await checkPassword(which, "x", { signal })).message).toBe("[]");
});

test("what is no login has no part in locking the account", () => {
  const service = (name: string) =>
    readFileSync(
      new URL(`../../../../scripts/native/linux/session/${name}.pam`, import.meta.url),
      "utf8",
    ).replace(/^#.*$/gm, "");
  // An include would bring in the system's own count of failed logins.
  expect(service("yore-check")).not.toMatch(/include|substack|faillock|oo7/);
  expect(service("yore")).toContain("auth include system-local-login");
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

test("one that was convinced goes on, and nobody waits for it", async () => {
  const marks = mkdtempSync(join(tmpdir(), "yore-pam-"));
  const script = (say: string, mark: string) =>
    `${ASK}; echo ${say}; sleep 2; : > "${marks}/${mark}"`;
  expect(await check(script("SUCCESS", "right"), "x")).toEqual({ right: true });
  // It is still at it.
  expect(existsSync(join(marks, "right"))).toBe(false);
  expect(await check(script("FAILURE", "wrong"), "x")).toEqual({ right: false });
  for (let i = 0; i < 800 && !existsSync(join(marks, "right")); i++) await Bun.sleep(10);
  expect(existsSync(join(marks, "right"))).toBe(true);
  // The other would have come this much later, had it gone on.
  await Bun.sleep(2500);
  expect(existsSync(join(marks, "wrong"))).toBe(false);
});
