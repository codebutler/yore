import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heard, soundIntoPipe } from "./heard.ts";

test("a name is a word of the command, and none of its script", () => {
  const name = '$(id) "; rm';
  const command = heard("/tmp/sound", name, ["engine", "--one"]);
  expect(command.slice(0, 2)).toEqual(["bash", "-c"]);
  expect(command[2]).not.toContain("$(id)");
  expect(command.slice(3)).toEqual(["heard", "/tmp/sound", name, "engine", "--one"]);
});

test("what the player expects is what ALSA writes", () => {
  const [, , script = ""] = heard("/tmp/sound", "Palm", ["pumpkin"]);
  expect(script).toContain("--format=s16le --rate=44100 --channels=2");
  const settings = soundIntoPipe('/run/a "b"');
  expect(settings).toContain('file "/run/a \\"b\\""');
  expect(settings).toMatch(/format S16_LE\s+rate 44100\s+channels 2/);
});

test("the player ends when what started it was killed", async () => {
  const folder = mkdtempSync(join(tmpdir(), "heard-"));
  try {
    const [, , script = ""] = heard(join(folder, "sound"), "Palm", []);
    // The loop alone: a player that ends at once, and nobody to play for.
    const loop = /while (.*); do/.exec(script)?.[1] ?? "";
    const { exitCode } = Bun.spawnSync([
      "bash",
      "-c",
      `( sleep 0.2; ${loop}; echo $? > ${folder}/said ) & kill -9 $$`,
    ]);
    expect(exitCode).not.toBe(0);
    await Bun.sleep(1000);
    expect(readFileSync(join(folder, "said"), "utf8").trim()).toBe("1");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// A Mac's bash is older than the script.
test.skipIf(process.platform !== "linux")("a player that ends does not stop the program", () => {
  const folder = mkdtempSync(join(tmpdir(), "heard-"));
  try {
    const sound = join(folder, "sound");
    expect(Bun.spawnSync(["mkfifo", sound]).exitCode).toBe(0);
    const player = join(folder, "pacat");
    writeFileSync(player, `#!/bin/sh\necho "$LC_ALL" > ${folder}/said\nexit 1\n`);
    chmodSync(player, 0o755);
    const [program = "", ...args] = heard(sound, "Pokémon", [
      "sh",
      "-c",
      `head -c 1000000 /dev/zero > ${sound}; exit 3`,
    ]);
    const { exitCode } = Bun.spawnSync([program, ...args], {
      env: { ...process.env, PATH: `${folder}:${String(process.env["PATH"])}` },
      timeout: 10_000,
    });
    expect(exitCode).toBe(3);
    expect(readFileSync(join(folder, "said"), "utf8").trim()).toBe("C.UTF-8");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
