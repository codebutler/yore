// What may change this computer's people (session/yore-users), over a tree with a
// computer's files and tools that only write down what they were told.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GRACE = 1001;
const HELPER = join(import.meta.dir, "session/yore-users");
const PNG = Buffer.from("89504e470d0a1a0a00000000", "hex");
const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A computer of Ada (administrator), Grace and a service. */
function computer(
  options: {
    readonly administrators?: string;
    readonly sessions?: string;
    readonly me?: number;
    /** What Grace wrote about herself (chfn). */
    readonly about?: string;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "yore-users-"));
  made.push(root);
  for (const folder of [
    "etc",
    "tools",
    "home/ada",
    "home/grace/.hidden",
    "var/lib/AccountsService",
  ])
    mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, "home/grace/a"), "abc");
  writeFileSync(join(root, "home/grace/.hidden/b"), "defgh");
  writeFileSync(join(root, "etc/login.defs"), "UID_MIN 1000\nUID_MAX 60000\n");
  writeFileSync(
    join(root, "etc/passwd"),
    [
      "root:x:0:0::/root:/bin/bash",
      `ada:x:59998:1::${root}/home/ada:/bin/bash`,
      `grace:x:${String(GRACE)}:1:${options.about ?? ""}:${root}/home/grace:/bin/bash`,
      "greeter:x:101:1::/:/usr/bin/nologin",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "etc/group"),
    `root:x:0:\nwheel:x:998:${options.administrators ?? "ada"}\n`,
  );
  const tool = (name: string, script = "") => {
    writeFileSync(
      join(root, "tools", name),
      `#!/bin/sh\necho "${name} $*" >>"${root}/told"\n${script}\n`,
      { mode: 0o755 },
    );
  };
  for (const name of ["useradd", "usermod", "gpasswd", "chown", "crontab", "atq", "atrm"])
    tool(name);
  tool("userdel", `sed -i.old "/^grace:/d" "${root}/etc/passwd"`);
  tool("chpasswd", `cat >"${root}/password"`);
  tool("passwd", 'echo "$2 P"');
  tool("getent", `grep "^$2:" "${root}/etc/$1"`);
  tool("sleep");
  tool("loginctl", `[ "$1" != list-sessions ] || echo "${options.sessions ?? ""}"`);
  // Whoever runs the test owns the files.
  tool("stat", `echo ${String(GRACE)}`);
  const run = (args: readonly string[], input: string | Buffer = "") => {
    const { status, stdout, stderr } = spawnSync("sh", [HELPER, ...args], {
      input,
      encoding: "utf8",
      env: {
        YORE_USERS_ROOT: root,
        YORE_USERS_PATH: `${join(root, "tools")}:/usr/bin:/bin`,
        PKEXEC_UID: String(options.me ?? 59998),
      },
    });
    return { status, out: stdout.trim(), said: stderr.trim() };
  };
  const told = () =>
    existsSync(join(root, "told")) ? readFileSync(join(root, "told"), "utf8") : "";
  return { root, run, told };
}

test("nobody is removed who is there, asks, or is the last administrator", () => {
  const { run, told } = computer();
  expect(run(["remove", "ada", "keep"]).said).toContain("yourself");
  expect(computer({ me: 5 }).run(["remove", "ada", "keep"]).said).toContain("only administrator");
  const here = computer({ sessions: `3 ${String(GRACE)} grace seat0` });
  expect(here.run(["remove", "grace", "delete"]).said).toContain("logged in");
  expect(run(["administrator", "ada", "no"]).said).toContain("only administrator");
  // A service, somebody unknown, and what is no name.
  for (const name of ["greeter", "root", "nobody-knows", "../ada", "ada:x", ""])
    expect(run(["remove", name, "delete"]).status).toBe(3);
  expect(told() + here.told()).not.toContain("userdel");
});

test("nobody is removed while a program of theirs runs", () => {
  const { root, run, told } = computer();
  const runs = (uids: string) => {
    mkdirSync(join(root, "proc/71"), { recursive: true });
    writeFileSync(join(root, "proc/71/status"), `Name:\tsh\nUid:\t${uids}\nGid:\t1\t1\t1\t1\n`);
  };
  // One that became somebody else, and can become her again.
  runs(`5\t5\t${String(GRACE)}\t5`);
  expect(run(["remove", "grace", "delete"]).said).toContain("still has programs running");
  expect(told()).not.toContain("userdel");
  // A longer number is somebody else's.
  runs(`${String(GRACE)}0\t2${String(GRACE)}\t5\t5`);
  expect(run(["remove", "grace", "delete"]).status).toBe(0);
});

test("what somebody writes about themselves is not read as where their files are", () => {
  // The echo of some shells makes colons of the first, and ends at the second.
  for (const about of ["Grace,\\0072/home/ada\\0072/bin/false\\0072", "Grace,\\c"]) {
    const { root, run } = computer({ about });
    expect(run(["count", "grace"]).out).toBe(`2 8 ${root}/home/grace`);
    expect(run(["remove", "grace", "keep"]).out).toBe(join(root, "home/grace.removed"));
  }
});

test("files that are kept are out of the way of the next one of that name", () => {
  const { root, run, told } = computer();
  mkdirSync(join(root, "home/grace.removed"));
  const { status, out } = run(["remove", "grace", "keep"]);
  expect({ status, out }).toEqual({ status: 0, out: join(root, "home/grace.removed2") });
  expect(readFileSync(join(out, ".hidden/b"), "utf8")).toBe("defgh");
  expect(statSync(out).mode & 0o777).toBe(0o700);
  expect(told()).toContain("userdel -- grace");
  expect(told()).toContain(`chown root:root -- ${out}`);
});

test("files are deleted only when that was said", () => {
  const { run, told } = computer();
  expect(run(["remove", "grace"]).status).toBe(3);
  expect(run(["remove", "grace", "yes"]).status).toBe(3);
  expect(told()).not.toContain("userdel");
  run(["remove", "grace", "delete"]);
  expect(told()).toContain("userdel -r -- grace");
});

test("a new user's password is in no command line, and a bad name makes nobody", () => {
  const { root, run, told } = computer();
  for (const name of ["Eve", "e:x", "-r", "", "e e"])
    expect(run(["add", name, "no", "Eve"], "secret\n").status).toBe(3);
  expect(run(["add", "eve", "no", "Eve:0:0"], "secret\n").status).toBe(3);
  expect(run(["add", "eve", "no", "Eve"], "\n").said).toContain("password");
  expect(run(["add", "grace", "no", "Grace"], "secret\n").said).toContain("already");
  expect(told()).not.toContain("useradd");
  expect(run(["add", "eve", "yes", "Eve Löwe"], "secret\n").status).toBe(0);
  expect(told()).toContain("-c Eve Löwe -- eve");
  expect(told()).toContain("usermod -aG wheel -- eve");
  expect(told()).not.toContain("secret");
  expect(readFileSync(join(root, "password"), "utf8")).toBe("eve:secret\n");
});

test("one's own picture is one's own alone, and is a picture", () => {
  const { root, run } = computer({ me: GRACE });
  // getent knows them by number here.
  writeFileSync(join(root, "tools/getent"), `#!/bin/sh\ngrep ":x:$2:" "${root}/etc/$1"\n`, {
    mode: 0o755,
  });
  const icon = join(root, "var/lib/AccountsService/icons/grace");
  expect(run(["own-picture"], "<svg/>").said).toContain("can't be used as a picture");
  expect(existsSync(icon)).toBe(false);
  expect(run(["own-picture"], PNG).status).toBe(0);
  expect(readFileSync(icon)).toEqual(PNG);
  expect(run(["own-picture"]).status).toBe(0);
  expect(existsSync(icon)).toBe(false);
});
