import { expect, test } from "bun:test";
import { fingerprintIn, sshFailure } from "./ssh.ts";

test("the key in ssh's question about a server it never saw", () => {
  expect(
    fingerprintIn(
      "The authenticity of host 'nas (192.0.2.7)' can't be established.\nED25519 key fingerprint is SHA256:uNiVztksCsDhcc0u9e8BrrQXVUpKZIDTMczCvj3tD2s.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ",
    ),
  ).toBe("SHA256:uNiVztksCsDhcc0u9e8BrrQXVUpKZIDTMczCvj3tD2s");
  expect(fingerprintIn("ada@nas's password: ")).toBe("");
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
});
