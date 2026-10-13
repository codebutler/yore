import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseProject } from "./project-model.ts";
import { controlPreview } from "./control-preview.ts";
import { startTestRun } from "./test-run.ts";

const clock = () =>
  parseProject(readFileSync(new URL("../../../apps/clock/clock.wrap", import.meta.url), "utf8"));

test("Clock's design picture gets literal, deterministic data from its UserControl", () => {
  const project = clock();
  const unit = project.userControls[0]!;
  expect(controlPreview(unit, {})).toEqual({
    canvas: "face",
    data: { hour: 10, minute: 8, second: 30 },
  });
  expect(controlPreview(unit, { hour: 4 })?.data.hour).toBe(4);
});

test("Clock's live analog UserControl paints and owns its own timer", async () => {
  const run = await startTestRun(clock());
  try {
    expect(run.timers()).toHaveLength(2); // digital/calendar and analog face
    const commands = await run.paint("c_analog_face~c_face");
    expect(commands).toHaveLength(18);
  } finally {
    await run.vm.dispose();
  }
});
