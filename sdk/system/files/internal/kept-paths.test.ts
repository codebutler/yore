import { expect, test } from "bun:test";
import { keepsSecrets } from "./kept-paths.ts";

test("keys, keyrings and password stores are left out, and nothing beside them", () => {
  const secret = (path: string) => keepsSecrets(`/home/ann/${path}`, "/home/ann");
  expect(secret(".ssh/id_ed25519")).toBe(true);
  expect(secret(".gnupg/private-keys-v1.d/a.key")).toBe(true);
  expect(secret(".local/share/keyrings/login.keyring")).toBe(true);
  expect(secret(".config/keepassxc/keepassxc.ini")).toBe(true);
  expect(secret("Documents/Passwords.KDBX")).toBe(true);
  expect(secret("Documents/notes.txt")).toBe(false);
  expect(secret(".sshrc")).toBe(false);
  expect(secret("work/.ssh-notes/a.txt")).toBe(false);
  expect(keepsSecrets("/home/bob/.ssh/config", "/home/ann")).toBe(false);
});
