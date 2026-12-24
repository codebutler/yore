// What the package does as it goes (packaging/arch/yore-desktop.install): greetd
// does not start with a PAM service that is no longer there, and there would be
// no login on the screen; and a login that starts what is gone comes back to the
// prompt without a word.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../../packaging/arch/yore-desktop.install");

/** greetd's configuration after the package has gone, where `sessions` are
 *  installed by what they start. */
function after(config: string, name = "config.toml", sessions: string[] = []): string {
  const folder = mkdtempSync(join(tmpdir(), "yore-removal-"));
  try {
    const path = join(folder, name);
    writeFileSync(path, config);
    mkdirSync(join(folder, "sessions"));
    for (const [i, exec] of ["yore-session", ...sessions].entries())
      writeFileSync(
        join(folder, `sessions/${String(i)}.desktop`),
        `[Desktop Entry]\nName=One\nExec=${exec}\n[Desktop Action a]\nExec=other\n`,
      );
    const { status } = spawnSync("sh", ["-c", '. "$1"; pre_remove', "sh", SCRIPT], {
      env: {
        PATH: "/usr/bin:/bin",
        YORE_GREETD_CONFIG: folder,
        YORE_SESSIONS: join(folder, "sessions"),
      },
    });
    expect(status).toBe(0);
    return readFileSync(path, "utf8");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a login that uses Yore's PAM service gets greetd's own back", () => {
  const rest = '# service = "yore-login"\n[default_session]\ncommand = "tuigreet --cmd sway"\n';
  expect(after(`[general]\nservice = "yore-login" # mine\n${rest}`)).toBe(
    `[general]\nservice = "greetd" # mine\n${rest}`,
  );
  // The file greetd looks for first.
  expect(after("[general]\n  service='yore-login'\n", "greetd.conf")).toBe(
    '[general]\n  service="greetd"\n',
  );
});

test("a login in text that starts Yore starts what is there instead", () => {
  const command = (text: string) => `[default_session]\ncommand = ${text}\nuser = "greeter"\n`;
  const tuigreet = (cmd: string) => command(`"tuigreet --time --cmd ${cmd} --remember"`);
  // A shell, where there is no other desktop, or none that is whole.
  expect(after(tuigreet("yore-session"))).toBe(tuigreet("'bash'"));
  expect(after(tuigreet("yore-session"), "config.toml", ["gone-session", "ls %u"])).toBe(
    tuigreet("'bash'"),
  );
  // `ls` is a desktop here: it is there.
  const sessions = ["gone-session", "ls --session=one"];
  for (const cmd of ["yore-session", "'yore-session'", "/usr/bin/yore-session"])
    expect(after(tuigreet(cmd), "greetd.conf", sessions)).toBe(tuigreet("'ls --session=one'"));
  expect(after(command('"agreety -c yore-session"'))).toBe(command("\"agreety -c 'bash'\""));
  expect(after(command("'agreety --cmd=yore-session'"), "config.toml", sessions)).toBe(
    command("'agreety --cmd=\"ls --session=one\"'"),
  );
});

test("any other configuration stays as it is", () => {
  for (const config of [
    "",
    '[general]\nservice = "mine"\n',
    '[general]\nservice = "yore-login2"\n',
    '[default_session]\ncommand = "tuigreet --cmd yore-session2"\n',
    '# command = "tuigreet --cmd yore-session"\n',
  ])
    expect(after(config)).toBe(config);
});
