// What greetd is started with (session/greetd-options) and the switch for it
// (session/yore-login-screen), over a tree that has a computer's files. Whatever
// is wrong with Yore's part, greetd starts with its own configuration.
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";

const SESSION = join(import.meta.dir, "session");
const SHELLS = [["bash", "--posix"], ["dash"]].filter(([shell = ""]) => Bun.which(shell) !== null);
if (!SHELLS.length) SHELLS.push(["/bin/sh"]);
const ME = userInfo().username;
const PAM = `#%PAM-1.0
auth     include  greetd
-auth    optional pam_other.so
account  include  greetd
session  include  greetd
-session optional pam_other.so auto_start
`;
const OPTIONS = "usr/lib/yore/greetd/greetd-options";
const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

function computer(config: string | null, shell: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), "yore-greetd-"));
  made.push(root);
  const put = (path: string, text: string, mode = 0o644) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    chmodSync(join(root, path), mode);
  };
  if (config !== null) put("etc/greetd/config.toml", config);
  put("etc/pam.d/greetd", PAM);
  put("etc/pam.d/yore-login", PAM);
  put("usr/lib/systemd/system/greetd.service", "");
  put("run/there", "");
  put("var/lib/there", "");
  for (const name of ["yore-greeter", "yore-compositor", "tuigreet"])
    put(`usr/bin/${name}`, "#!/bin/sh\nexit 0\n", 0o755);
  put("usr/bin/systemctl", `#!/bin/sh\necho "$@" >> "${root}/systemctl"\n`, 0o755);
  mkdirSync(join(root, dirname(OPTIONS)), { recursive: true });
  for (const name of ["greetd-options", "greetd.conf"])
    copyFileSync(join(SESSION, name), join(root, dirname(OPTIONS), name));
  let up = 100;
  const run = (script: string, ...args: string[]) => {
    put("proc/uptime", `${String(up)}.25 1.00\n`);
    const done = spawnSync(shell[0] ?? "", [...shell.slice(1), script, ...args], {
      encoding: "utf8",
      timeout: 15_000,
      env: { PATH: `${root}/usr/bin:/usr/bin:/bin`, YORE_GREETD_ROOT: root },
    });
    return { said: done.stdout.trim(), why: done.stderr.trim(), status: done.status };
  };
  return {
    root,
    put,
    later: (seconds: number) => (up += seconds),
    start: () => run(join(root, OPTIONS), "start"),
    check: () => run(join(root, OPTIONS), "check"),
    turn: (to: string) => run(join(SESSION, "yore-login-screen"), to),
    written: () => readFileSync(join(root, "run/yore-login-screen/config"), "utf8"),
    options: `--config ${root}/run/yore-login-screen/config`,
  };
}

/** The configuration of a computer that logs somebody in by itself. */
const THEIRS = `[terminal]
vt = 7   
switch=false

# Logs straight in once.
[initial_session]
command = "/usr/local/bin/start a=b"
user = "june"

[default_session]
command = "tuigreet --cmd yore-session"
user = "${ME}"
`;

describe.each(SHELLS.map((shell) => [shell.join(" "), shell] as const))("%s", (_name, shell) => {
  test("Yore's login screen takes the place of the login, and nothing else changes", () => {
    const pc = computer(THEIRS, shell);
    expect(pc.start()).toEqual({ said: pc.options, why: "", status: 0 });
    expect(pc.written()).toBe(`[terminal]
vt = 7
switch = false
[general]
service = "yore-login"
[default_session]
command = "yore-greeter"
user = "${ME}"
service = "greetd"
[initial_session]
command = "/usr/local/bin/start a=b"
user = "june"
`);
    expect(existsSync(join(pc.root, "run/yore-greeter"))).toBe(true);
    expect(readFileSync(join(pc.root, "etc/greetd/config.toml"), "utf8")).toBe(THEIRS);
    expect(pc.check().said).toContain("june is logged in by itself");
  });

  test("what greetd would read is what is kept", () => {
    const pc = computer("[terminal]\nvt = 2\n", shell);
    // The first of the two files is the one that counts, and a section's last.
    pc.put(
      "etc/greetd/greetd.conf",
      `[general]\nrunfile = "/a"\nsource_profile = true\n[ general ]\nservice = 'greetd'\nsource_profile == false
[terminal]\nvt = current\n[default_session]\ncommand = "x"\nuser = ${ME}\nservice = "theirs"\n`,
    );
    pc.start();
    expect(pc.written()).toBe(
      `[terminal]\nvt = current\n[general]\nservice = "yore-login"\nsource_profile = false
[default_session]\ncommand = "yore-greeter"\nuser = ${ME}\nservice = "theirs"\n`,
    );
  });

  test("a PAM service of the computer's own stays, if it is whole", () => {
    const pc = computer(`${THEIRS}[general]\nservice = "finger"\n`, shell);
    expect(pc.start().why).toContain("the PAM service finger is missing");
    pc.put("etc/pam.d/finger", "@include greetd\n");
    expect(pc.start().said).toBe(pc.options);
    expect(pc.written()).toContain('service = "finger"');
  });

  test("with a part missing or damaged greetd starts with its own", () => {
    const wrong: Record<string, (pc: ReturnType<typeof computer>) => void> = {
      "the PAM service yore-login is missing": (pc) => {
        rmSync(join(pc.root, "etc/pam.d/yore-login"));
        pc.put("etc/pam.d/yore-login.pacsave", PAM);
      },
      "the PAM service yore-login is damaged": (pc) => {
        pc.put("etc/pam.d/yore-login", PAM.replace("account  include", "acc\0unt"));
      },
      "includes greetd, which is missing": (pc) => {
        rmSync(join(pc.root, "etc/pam.d/greetd"));
      },
      "yore-greeter is missing": (pc) => {
        truncateSync(join(pc.root, "usr/bin/yore-greeter"));
      },
      "yore-greeter is damaged": (pc) => {
        pc.put("usr/bin/yore-greeter", "#!/bin/sh\nif true; then\n", 0o755);
      },
      "yore-compositor is missing": (pc) => {
        rmSync(join(pc.root, "usr/bin/yore-compositor"));
      },
      "there is no user nobody-here": (pc) => {
        pc.put("etc/greetd/config.toml", THEIRS.replace(ME, "nobody-here"));
      },
      "config.toml cannot be read": (pc) => {
        pc.put("etc/greetd/config.toml", `${THEIRS}\nwhat is this\n`);
      },
      "nothing can be written": (pc) => {
        // As on a disk that takes nothing more: a file stands in the way.
        pc.put("run/yore-login-screen", "");
      },
    };
    for (const [why, breaks] of Object.entries(wrong)) {
      const pc = computer(THEIRS, shell);
      breaks(pc);
      const done = pc.start();
      expect([why, done.said, done.status]).toEqual([why, "", 1]);
      expect(done.why).toContain(why);
    }
    // An empty one lets nobody in either.
    const pc = computer(THEIRS, shell);
    pc.put("etc/pam.d/yore-login", "");
    expect(pc.start().said).toBe("");
  }, 60_000);

  test("one cut off anywhere says nothing, or all of it", () => {
    const pc = computer(THEIRS, shell);
    const whole = readFileSync(join(pc.root, OPTIONS), "utf8");
    for (let at = 0; at < whole.length; at += 311) {
      writeFileSync(join(pc.root, OPTIONS), whole.slice(0, at));
      rmSync(join(pc.root, "run/yore-login-screen"), { recursive: true, force: true });
      expect([at, pc.start().said]).toEqual([at, ""]);
    }
  }, 60_000);

  test("a greetd that ends as soon as it is started gets its own configuration, for a while", () => {
    const pc = computer(THEIRS, shell);
    const starts = () => pc.start().said;
    expect([starts(), (pc.later(2), starts()), (pc.later(2), starts())]).toEqual([
      pc.options,
      pc.options,
      "",
    ]);
    pc.later(300);
    expect(starts()).toBe("");
    expect(pc.check().why).toContain("a while ago");
    const past = Date.now() / 1000 - 11 * 60;
    utimesSync(join(pc.root, "run/yore-login-screen/failed"), past, past);
    expect(starts()).toBe(pc.options);
    // Now and then is no failure.
    for (let i = 0; i < 5; i++) {
      pc.later(60);
      expect(starts()).toBe(pc.options);
    }
  }, 60_000);

  test("greetd starts, whatever its options are", () => {
    const pc = computer(THEIRS, shell);
    const conf = readFileSync(join(SESSION, "greetd.conf"), "utf8");
    // As systemd reads the line: quotes around the last word, `$$` for `$`.
    const line = /^ExecStart=\/bin\/sh -c '(.+)'$/m.exec(conf)?.[1]?.replaceAll("$$", "$") ?? "";
    pc.put("usr/bin/greetd", '#!/bin/sh\necho "greetd $*"\n', 0o755);
    const greetd = () =>
      spawnSync(
        shell[0] ?? "",
        [...shell.slice(1), "-c", line.replace("/usr/lib", `${pc.root}/usr/lib`)],
        {
          encoding: "utf8",
          env: {
            PATH: `${pc.root}/usr/bin:${process.env["PATH"] ?? ""}`,
            YORE_GREETD_ROOT: pc.root,
          },
        },
      ).stdout.trim();
    pc.start();
    // A Mac may have no `timeout`.
    if (Bun.which("timeout")) {
      expect(greetd()).toBe(`greetd ${pc.options}`);
      pc.put(OPTIONS, '#!/bin/sh\ntrap "" TERM\nsleep 60\n', 0o755);
      expect(greetd()).toBe("greetd");
    }
    pc.put(OPTIONS, "if (((", 0o755);
    expect(greetd()).toBe("greetd");
    rmSync(join(pc.root, OPTIONS));
    expect(greetd()).toBe("greetd");
  }, 60_000);

  test("it is switched with one file, and only when it can work", () => {
    const pc = computer(THEIRS, shell);
    const file = join(pc.root, "etc/systemd/system/greetd.service.d/yore.conf");
    expect(pc.turn("status").said).toBe("off");
    rmSync(join(pc.root, "etc/pam.d/yore-login"));
    expect(pc.turn("on").why).toContain("the PAM service yore-login is missing");
    expect(existsSync(dirname(file))).toBe(false);
    pc.put("etc/pam.d/yore-login", PAM);
    rmSync(join(pc.root, "usr/bin/tuigreet"));
    if (!Bun.which("tuigreet") && !Bun.which("agreety"))
      expect(pc.turn("on").why).toContain("no login in text");
    pc.put("usr/bin/tuigreet", "#!/bin/sh\n", 0o755);
    expect(pc.turn("on").status).toBe(0);
    // A file, for systemd does without a service whose link leads nowhere.
    expect(readFileSync(file, "utf8")).toBe(readFileSync(join(SESSION, "greetd.conf"), "utf8"));
    expect(lstatSync(file).isFile()).toBe(true);
    expect(pc.turn("on").status).toBe(0);
    expect(readFileSync(join(pc.root, "systemctl"), "utf8").match(/daemon-reload/g)).toHaveLength(
      1,
    );
    expect(pc.turn("status").said).toBe(
      "on\ngreetd starts with Yore's login screen\njune is logged in by itself when the computer starts",
    );
    // One of an older version is still ours, and brought up to date.
    writeFileSync(file, "# Yore's login screen, for greetd: as it was\n");
    expect(pc.turn("status").said).toStartWith("on\n");
    pc.turn("on");
    expect(readFileSync(file, "utf8")).toContain("ExecStart=");
    expect(pc.turn("off").status).toBe(0);
    expect(existsSync(dirname(file))).toBe(false);
    // Somebody else's is left alone.
    mkdirSync(dirname(file));
    symlinkSync("/elsewhere", file);
    expect(pc.turn("on").status).toBe(1);
    pc.turn("off");
    expect(readlinkSync(file)).toBe("/elsewhere");
  }, 30_000);
});
