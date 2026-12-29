import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASKPASS, questionReader, readQuestion, sshFailure, sshNames } from "./ssh.ts";

const SETTINGS = "host nas\nuser ada\nhostname files.example.org\nport 22\nproxyjump gate\n";
const KEY = (name: string) =>
  `The authenticity of host '${name} (192.0.2.7)' can't be established.\nED25519 key fingerprint is: SHA256:uNiVztksCsDhcc0u9e8BrrQXVUpKZIDTMczCvj3tD2s\nThis key is not known by any other names.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `;

test("a password and a yes are for the server that was named, and for none on the way", () => {
  const names = sshNames(SETTINGS);
  const read = (asked: string) => readQuestion(asked, names);
  expect(read(KEY("files.example.org"))).toEqual({
    is: "key",
    fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BrrQXVUpKZIDTMczCvj3tD2s",
  });
  expect(read(KEY("gate"))).toEqual({ is: "another", wants: "key", name: "gate" });
  expect(read("ada@files.example.org's password: ")).toEqual({ is: "password" });
  expect(read("(ada@files.example.org) Password: ")).toEqual({ is: "password" });
  for (const asked of ["ada@gate's password: ", "(ada@gate) ada@files.example.org's password: "])
    expect(read(asked)).toEqual({ is: "another", wants: "password", name: "ada@gate" });
  // Nobody says whose it is; a key's own; and another question altogether.
  for (const asked of [
    "Password: ",
    "Enter passphrase for key '/home/ada/ada@files.example.org's password': ",
    "(ada@files.example.org) Verification code: ",
  ])
    expect(read(asked)).toEqual({ is: "else" });
});

test("a key that cannot be read gets no fingerprint, and no other server's name", () => {
  const read = (asked: string) => readQuestion(asked, sshNames(SETTINGS));
  const none = { is: "key", fingerprint: "" } as const;
  expect(read("The authenticity of host 'files.example.org (192.0.2.7)' can't be")).toEqual(none);
  expect(read("Are you sure you want to continue connecting (yes/no)? ")).toEqual(none);
});

test("a question is read whole, however it comes", () => {
  const asked = [KEY("files.example.org"), "ada@files.example.org's password: ", "Schlüssel? "];
  const bytes = new TextEncoder().encode(asked.map((each) => `${each}\0`).join(""));
  const lines: Uint8Array[] = [];
  for (let from = 0; from < bytes.length; ) {
    const end = bytes.indexOf(10, from);
    const to = end < 0 ? bytes.length : end + 1;
    lines.push(bytes.subarray(from, to));
    from = to;
  }
  for (const pieces of [[bytes], lines, Array.from(bytes, (byte) => Uint8Array.of(byte))]) {
    const read = questionReader();
    expect(pieces.flatMap((piece) => read(piece))).toEqual(asked);
  }
  // What has no end yet is no question.
  expect(questionReader()(new TextEncoder().encode("The authenticity of host"))).toEqual([]);
});

for (const shell of ["sh", "bash", "dash", "zsh", "busybox"])
  test.skipIf(!Bun.which(shell))(`the script hands a question on whole (${shell})`, () => {
    const folder = mkdtempSync(join(tmpdir(), "yore-ask-"));
    try {
      const [script, question] = [join(folder, "ask"), join(folder, "question")];
      writeFileSync(script, ASKPASS);
      writeFileSync(join(folder, "answer"), " a \\ b%s\n");
      const asked = `${KEY("files.example.org")} 100%s \\n`;
      const said = execFileSync(shell, [...(shell === "busybox" ? ["sh"] : []), script, asked], {
        env: { ...process.env, YORE_ASK: folder },
        encoding: "utf8",
      });
      expect(questionReader()(readFileSync(question))).toEqual([asked]);
      expect(said).toBe(" a \\ b%s\n");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

test("the name that ssh knows a server's key by", () => {
  expect(sshNames("user ada\nhostname nas\nport 2222\n").known).toBe("[nas]:2222");
  expect(sshNames("user ada\nhostname 192.0.2.7\nport 2222\nhostkeyalias nas.local\n")).toEqual({
    user: "ada",
    host: "nas.local",
    known: "nas.local",
  });
});

test("what ssh says on its way out has a code", () => {
  const code = (said: string) => sshFailure(said).code;
  expect(code("ada@nas: Permission denied (publickey,password).\r\n")).toBe("EACCES");
  expect(code("ssh: connect to host nas port 22: Connection refused\r\n")).toBe("ECONNREFUSED");
  expect(code("ssh: Could not resolve hostname nas: Name or service not known")).toBe("ENOTFOUND");
  // A key that changed also ends in a line about the check.
  expect(
    code("@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed."),
  ).toBe("EPROTO");
  expect(code("")).toBe("ENOTCONN");
  // As sshd does after wrong passwords (PerSourcePenalties).
  const reset = sshFailure("Connection reset by 192.0.2.7 port 22\r\n");
  expect(reset.code).toBe("ENOTCONN");
  expect(reset.message).toContain("Try again in a few minutes");
});
