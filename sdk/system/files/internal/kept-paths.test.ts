import { expect, test } from "bun:test";
import { isPrivateKey, keepsSecrets } from "./kept-paths.ts";

test("keys, keyrings and password stores are left out, and nothing beside them", () => {
  const secret = (path: string) => keepsSecrets(`/home/ann/${path}`, "/home/ann");
  expect(secret(".ssh/id_ed25519")).toBe(true);
  expect(secret(".gnupg/private-keys-v1.d/a.key")).toBe(true);
  expect(secret(".local/share/keyrings/login.keyring")).toBe(true);
  expect(secret(".config/keepassxc/keepassxc.ini")).toBe(true);
  expect(secret("Documents/Passwords.KDBX")).toBe(true);
  for (const path of [
    ".netrc",
    ".git-credentials",
    ".config/git/credentials",
    ".aws/credentials",
    ".config/gh/hosts.yml",
    ".docker/config.json",
    ".kube/config",
    "work/server.key",
    "work/server.PEM",
    "work/me.p12",
    "work/me.pfx",
    ".mozilla/firefox/a.default/logins.json",
    ".mozilla/firefox/a.default/key4.db",
    ".config/google-chrome/Default/Login Data",
  ])
    expect([path, secret(path)]).toEqual([path, true]);
  for (const path of [".config/git/config", "work/keys.txt", "work/Login Data.txt", ".awsome/a"])
    expect([path, secret(path)]).toEqual([path, false]);
  expect(secret("Documents/notes.txt")).toBe(false);
  expect(secret(".sshrc")).toBe(false);
  expect(secret("work/.ssh-notes/a.txt")).toBe(false);
  expect(keepsSecrets("/home/bob/.ssh/config", "/home/ann")).toBe(false);
});

test("a private key is known by its first line, a public one and a text about keys are not", () => {
  const key = (text: string) => isPrivateKey(new TextEncoder().encode(text));
  for (const kind of ["", "RSA ", "EC ", "OPENSSH ", "ENCRYPTED "])
    expect(key(`-----BEGIN ${kind}PRIVATE KEY-----\nb3Bl`)).toBe(true);
  expect(key("-----BEGIN PGP PRIVATE KEY BLOCK-----\n")).toBe(true);
  expect(key("PuTTY-User-Key-File-3: ssh-ed25519\r\n")).toBe(true);
  expect(key("-----BEGIN PUBLIC KEY-----\n")).toBe(false);
  expect(key("-----BEGIN CERTIFICATE-----\n")).toBe(false);
  expect(key("A key begins -----BEGIN PRIVATE KEY-----")).toBe(false);
  expect(key("")).toBe(false);
});
