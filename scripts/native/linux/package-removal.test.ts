// What the package does as it goes (packaging/arch/yore-desktop.install): greetd
// does not start with a PAM service that is no longer there, and there would be
// no login on the screen.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../../../packaging/arch/yore-desktop.install");

/** greetd's configuration after the package has gone. */
function after(config: string, name = "config.toml"): string {
  const folder = mkdtempSync(join(tmpdir(), "yore-removal-"));
  try {
    const path = join(folder, name);
    writeFileSync(path, config);
    const { status } = spawnSync("sh", ["-c", '. "$1"; pre_remove', "sh", SCRIPT], {
      env: { PATH: "/usr/bin:/bin", YORE_GREETD_CONFIG: folder },
    });
    expect(status).toBe(0);
    return readFileSync(path, "utf8");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a login that uses Yore's PAM service gets greetd's own back", () => {
  const rest =
    '# service = "yore-login"\n[default_session]\ncommand = "tuigreet --cmd yore-session"\n';
  expect(after(`[general]\nservice = "yore-login" # mine\n${rest}`)).toBe(
    `[general]\nservice = "greetd" # mine\n${rest}`,
  );
  // The file greetd looks for first.
  expect(after("[general]\n  service='yore-login'\n", "greetd.conf")).toBe(
    '[general]\n  service="greetd"\n',
  );
});

test("any other configuration stays as it is", () => {
  for (const config of [
    "",
    '[general]\nservice = "mine"\n',
    '[general]\nservice = "yore-login2"\n',
  ])
    expect(after(config)).toBe(config);
});
