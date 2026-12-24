// What the package does as it goes (packaging/arch/yore-desktop.install): greetd
// does not start with a PAM service that is no longer there, and there would be
// no login on the screen; and a login that starts what is gone comes back to the
// prompt without a word.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../../packaging/arch/yore-desktop.install");

const KEPT = ".before-yore-went";

/** What the package leaves as it goes, where `sessions` are installed by what they
 *  start: greetd's configuration, what pacman says, and the files that it kept. */
function removed(
  config: string,
  { name = "config.toml", sessions = [] as string[], kept = [] as string[] } = {},
) {
  const folder = mkdtempSync(join(tmpdir(), "yore-removal-"));
  try {
    const path = join(folder, name);
    writeFileSync(path, config);
    for (const end of kept) writeFileSync(path + end, "from before");
    mkdirSync(join(folder, "sessions"));
    for (const [i, exec] of ["yore-session", ...sessions].entries())
      writeFileSync(
        join(folder, `sessions/${String(i)}.desktop`),
        `[Desktop Entry]\nName=One\nExec=${exec}\n[Desktop Action a]\nExec=other\n`,
      );
    const { status, stdout } = spawnSync("sh", ["-c", '. "$1"; pre_remove', "sh", SCRIPT], {
      env: {
        PATH: "/usr/bin:/bin",
        YORE_GREETD_CONFIG: folder,
        YORE_SESSIONS: join(folder, "sessions"),
      },
    });
    expect(status).toBe(0);
    const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);
    return {
      config: readFileSync(path, "utf8"),
      said: stdout.toString(),
      kept: [KEPT, `${KEPT}.2`, `${KEPT}.3`].map((end) => read(path + end)),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const after = (config: string, name = "config.toml", sessions: string[] = []): string =>
  removed(config, { name, sessions }).config;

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
  for (const cmd of ["yore-session", "/usr/bin/yore-session"])
    expect(after(tuigreet(cmd), "greetd.conf", sessions)).toBe(tuigreet("'ls --session=one'"));
  expect(after(command('"agreety -c yore-session"'))).toBe(command("\"agreety -c 'bash'\""));
  expect(after(command("'agreety --cmd=yore-session'"), "config.toml", sessions)).toBe(
    command("'agreety --cmd=\"ls --session=one\"'"),
  );
});

test("quotes that are there stay whole, and what is in them is one word", () => {
  const command = (text: string) => `[default_session]\ncommand = ${text}\n`;
  for (const line of [
    `"sh -c 'tuigreet --cmd yore-session'"`,
    `'sh -c "tuigreet --cmd yore-session --time"'`,
    `"tuigreet --cmd 'yore-session' --time"`,
    String.raw`"tuigreet --cmd \"yore-session\""`,
    `"tuigreet --greeting 'Hello you' --cmd yore-session" # it's mine`,
    `"""tuigreet --cmd yore-session"""`,
  ]) {
    const gone = command(line);
    expect(after(gone)).toBe(gone.replace("yore-session", "bash"));
    // One of several words has no place there.
    expect(after(gone, "config.toml", ["ls -l", "ls"])).toBe(gone.replace("yore-session", "ls"));
  }
});

test("a login without a password becomes one with it", () => {
  for (const line of ['"yore-session"', "'/usr/bin/yore-session'"])
    expect(after(`[default_session]\ncommand = ${line} # me\nuser = "me"\n`)).toBe(
      '[default_session]\ncommand = "agreety --cmd bash" # me\nuser = "me"\n',
    );
});

test("a line of another form stays, and pacman says which", () => {
  for (const line of [
    `command = "tuigreet --cmd 'yore-session --debug'"`,
    'command = "sh -c yore-session"',
    'environments = ["yore-session"]',
  ]) {
    const { config, said, kept } = removed(`[default_session]\n${line}\n`);
    expect(config).toBe(`[default_session]\n${line}\n`);
    expect(said).toContain(`2:${line}`);
    expect(said).toContain("another command for yore-session");
    expect(kept).toEqual([null, null, null]);
  }
  // It is started once, and the login comes after it.
  const once = '[initial_session]\ncommand = "yore-session"\n';
  expect(after(`${once}[default_session]\ncommand = "yore-session"\n`)).toBe(
    `${once}[default_session]\ncommand = "agreety --cmd bash"\n`,
  );
});

test("the file from before is kept, and those of earlier times too", () => {
  const config = '[default_session]\ncommand = "tuigreet --cmd yore-session"\n';
  expect(removed(config).kept).toEqual([config, null, null]);
  expect(removed(config, { kept: [KEPT] }).kept).toEqual(["from before", config, null]);
  const third = removed(config, { kept: [KEPT, `${KEPT}.2`] });
  expect(third.kept).toEqual(["from before", "from before", config]);
  expect(third.said).toContain(`${KEPT}.3:`);
});

test("any other configuration stays as it is", () => {
  for (const config of [
    "",
    '[general]\nservice = "mine"\n',
    '[general]\nservice = "yore-login2"\n',
    '[default_session]\ncommand = "tuigreet --cmd yore-session2"\n',
    '# command = "tuigreet --cmd yore-session"\n',
  ])
    expect(removed(config)).toEqual({ config, said: "", kept: [null, null, null] });
});
