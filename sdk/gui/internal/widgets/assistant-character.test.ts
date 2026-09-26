import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { AssistantCharacter } from "./assistant-character.ts";

test("assistant character retains value-only animation and waveform state", () => {
  const renderer = new RecordingRenderer();
  const character = new AssistantCharacter().asleep().gesture("wave").waveform([0, 128, 255]);
  character.mount(renderer, "butler");

  expect(character.snapshot()).toMatchObject({
    kind: "assistant-character",
    state: {
      layout: {
        position: "relative",
        width: { unit: "px", value: 64 },
        height: { unit: "px", value: 64 },
      },
      content: {
        assistantCharacter: {
          asleep: true,
          gesture: "wave",
          gestureRevision: 1,
          waveform: [0, 128, 255],
        },
      },
    },
  });

  character.gesture("wave");
  expect(character.snapshot().state.content.assistantCharacter?.gestureRevision).toBe(2);
});
