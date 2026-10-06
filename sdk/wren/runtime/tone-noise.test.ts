// Audio.tone's noise colour and filter (B6 of the game-rewrite readiness
// plan: a card's flip is band-passed pink noise, Glider's vent low-passed
// noise), through the generated binding a Wren program calls.

import { expect, test } from "bun:test";
import { setCode } from "./form-model.ts";
import { blankProject, replaceForm, type ProjectDoc } from "./project-model.ts";
import { startTestRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

function project(load: string): ProjectDoc {
  const p = blankProject();
  const code = `import "gui/form" for Form
import "system/audio" for Audio
class Form1 is Form {
  Form_Load() {
${load}
  }
}
`;
  return wireByName(replaceForm(p, "f_1", setCode(p.forms[0]!.doc, code)));
}

test("a tone takes a noise colour and a filter that glides", async () => {
  const run = await startTestRun(
    project(`    Audio.tone({"type": "noise", "noise": "pink", "decay": 0.14, "filter": {"type": "bandpass", "freq": 3500, "q": 1.2}})
    Audio.tone({"type": "sawtooth", "freq": 220, "filter": {"type": "lowpass", "freq": 2000, "endFreq": 300}})`),
  );
  expect(run.vm.errors()).toEqual([]);
  expect(run.tones).toEqual([
    {
      type: "noise",
      noise: "pink",
      decay: 0.14,
      filter: { type: "bandpass", freq: 3500, q: 1.2 },
    },
    { type: "sawtooth", freq: 220, filter: { type: "lowpass", freq: 2000, endFreq: 300 } },
  ]);
  run.vm.dispose();
});

test("a filter type the desktop does not have is refused", async () => {
  const run = await startTestRun(
    project(`    var f = Fiber.new { Audio.tone({"filter": {"type": "notch", "freq": 900}}) }
    f.try()
    System.print(f.error)`),
  );
  // The binding refuses the record before anything plays.
  expect(run.vm.output()).toContain('Audio.tone: arg "options" expected record');
  expect(run.tones).toEqual([]);
  run.vm.dispose();
});
