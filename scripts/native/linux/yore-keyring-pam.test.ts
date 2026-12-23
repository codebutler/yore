// What the package adds to the ways in (session/yore-keyring-pam): over files
// as Arch Linux has them.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOGIN = `#%PAM-1.0

auth       requisite    pam_nologin.so
auth       include      system-local-login
account    include      system-local-login
session    include      system-local-login
password   include      system-local-login
`;
// Its last line has no end.
const GREETD = `#%PAM-1.0

auth       required     pam_securetty.so
auth       include      system-local-login
session    include      system-local-login`;
const PASSWD = "#%PAM-1.0\nauth\tinclude\tsystem-auth\npassword\tinclude\tsystem-auth\n";

let root = "";
const at = (name: string) => join(root, "etc/pam.d", name);
const read = (name: string) => readFileSync(at(name), "utf8");
const run = (action: string) =>
  spawnSync("sh", [join(import.meta.dir, "session/yore-keyring-pam"), action, root], {
    encoding: "utf8",
  });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yore-keyring-pam-"));
  mkdirSync(join(root, "etc/pam.d"), { recursive: true });
  writeFileSync(at("login"), LOGIN);
  writeFileSync(at("greetd"), GREETD);
  writeFileSync(at("passwd"), PASSWD);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
const provide = () => {
  mkdirSync(join(root, "usr/share/dbus-1/services"), { recursive: true });
  writeFileSync(
    join(root, "usr/share/dbus-1/services/org.freedesktop.secrets.service"),
    "[D-BUS Service]\n",
  );
};

test("each way in gets lines nobody can be locked out by, after its own", () => {
  chmodSync(at("login"), 0o640);
  expect(run("add")).toMatchObject({ status: 0, stderr: "" });
  expect(read("login")).toBe(
    `${LOGIN}-auth optional pam_oo7.so # yore-keyring
-session optional pam_oo7.so auto_start # yore-keyring
-password optional pam_oo7.so # yore-keyring
`,
  );
  expect(read("greetd").startsWith(`${GREETD}\n-auth optional`)).toBe(true);
  expect(read("greetd")).not.toContain("-password");
  expect(read("passwd")).toBe(`${PASSWD}-password optional pam_oo7.so # yore-keyring\n`);
  for (const name of ["login", "greetd", "passwd"])
    for (const line of read(name)
      .split("\n")
      .filter((each) => each.includes("pam_oo7")))
      expect(line).toMatch(/^-(auth|session|password) optional pam_oo7\.so /);
  expect(statSync(at("login")).mode & 0o777).toBe(0o640);
  expect(readdirSync(join(root, "etc/pam.d")).sort()).toEqual(["greetd", "login", "passwd"]);
});

test("they come once, and go again", () => {
  run("add");
  const once = read("login");
  run("add");
  expect(read("login")).toBe(once);
  run("remove");
  expect(read("login")).toBe(LOGIN);
  expect(read("greetd")).toBe(`${GREETD}\n`);
  expect(read("passwd")).toBe(PASSWD);
});

test("another keyring's computer is left as it is", () => {
  const others = `${LOGIN}session optional pam_gnome_keyring.so auto_start\n`;
  writeFileSync(at("login"), others);
  run("add");
  expect(read("login")).toBe(others);
  expect(read("greetd")).toContain("pam_oo7");
  // One installed later has ours taken out, and put back when it is gone.
  provide();
  run("add");
  expect(read("greetd")).toBe(`${GREETD}\n`);
  rmSync(join(root, "usr"), { recursive: true });
  run("add");
  expect(read("greetd")).toContain("pam_oo7");
});

test("lines of the user's own for oo7 are the user's", () => {
  const mine = `${LOGIN}session optional pam_oo7.so auto_start\n`;
  writeFileSync(at("login"), mine);
  run("add");
  run("remove");
  expect(read("login")).toBe(mine);
});

test("what is no file of its own stays, and so does what cannot be written", () => {
  rmSync(at("login"));
  symlinkSync("greetd", at("login"));
  rmSync(at("passwd"));
  writeFileSync(at("passwd"), "");
  expect(run("add").stderr).toContain("passwd stays as it was");
  expect(read("passwd")).toBe("");
  expect(readdirSync(join(root, "etc/pam.d")).sort()).toEqual(["greetd", "login", "passwd"]);
  expect(run("else").status).toBe(2);
});
