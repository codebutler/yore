import { expect, test } from "bun:test";
import { isSecret, keepsSecrets } from "./kept-paths.ts";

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
  const key = (text: string) => isSecret("a.txt", new TextEncoder().encode(text));
  for (const kind of ["", "RSA ", "EC ", "OPENSSH ", "ENCRYPTED "])
    expect(key(`-----BEGIN ${kind}PRIVATE KEY-----\nb3Bl`)).toBe(true);
  expect(key("-----BEGIN PGP PRIVATE KEY BLOCK-----\n")).toBe(true);
  expect(key("PuTTY-User-Key-File-3: ssh-ed25519\r\n")).toBe(true);
  expect(key("-----BEGIN PUBLIC KEY-----\n")).toBe(false);
  expect(key("-----BEGIN CERTIFICATE-----\n")).toBe(false);
  expect(key("A key begins -----BEGIN PRIVATE KEY-----")).toBe(false);
  expect(key("")).toBe(false);
});

test("a .key is a key, unless it is a presentation of Keynote's", () => {
  const secret = (name: string, start: string | number[]) =>
    isSecret(
      name,
      typeof start === "string" ? new TextEncoder().encode(start) : Uint8Array.from(start),
    );
  expect(secret("talk.key", "PK\x03\x04 Index/Document.iwa")).toBe(false);
  expect(secret("server.key", [0x30, 0x82, 0x04, 0xa4])).toBe(true);
  expect(secret("SERVER.KEY", "MIIEpAIBAAKCAQEA")).toBe(true);
  expect(secret("server.key", "PK")).toBe(true);
  expect(secret("server.key", "")).toBe(true);
  // An older presentation is a folder; what else is in one is judged as ever.
  expect(keepsSecrets("/home/ann/talk.key/index.apxl", "/home/ann")).toBe(false);
  expect(keepsSecrets("/home/ann/talk.key/server.pem", "/home/ann")).toBe(true);
});
