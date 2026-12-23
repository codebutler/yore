import { expect, test } from "bun:test";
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
