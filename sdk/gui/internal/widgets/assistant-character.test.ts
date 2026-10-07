import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { AssistantCharacter } from "./assistant-character.ts";
import { CHARACTER_GESTURES, type AssistantGesture } from "./assistant-character-motion.ts";
import { mouthEnvelope } from "./assistant-mouth.ts";

for (const gesture of Object.keys(CHARACTER_GESTURES) as AssistantGesture[]) {
  test(`composed character plays ${gesture}, restarts, and restores its pose`, () => {
    const { environment, scheduler } = recordingEnvironment(320, false);
    const character = new AssistantCharacter().gesture(gesture);
    const face = character.childNodes[0];
    environment.mount(character);
    scheduler.flush();
    const initial = structuredClone(face.state.paint);
    scheduler.advance(CHARACTER_GESTURES[gesture].durationMs * 0.3);
    expect(face.state.paint).not.toEqual(initial);
    character.gesture(gesture);
    scheduler.flush();
    expect(face.state.paint).toEqual(initial);
    scheduler.advance(CHARACTER_GESTURES[gesture].durationMs);
    expect(face.state.paint.transform).toEqual({ originX: 0.5, originY: 0.9 });
    expect(face.state.paint.opacity).toBeUndefined();
    environment.dispose();
    expect(scheduler.pending).toBe(0);
  });
}

test("character composes a robot, mouth, and sleep label, and updates the speech envelope", () => {
  const character = new AssistantCharacter().asleep();
  const face = character.childNodes[0];
  const [icon, mouth, zzz] = face.childNodes;
  expect(character.kind).toBe("box");
  expect(icon.state.content.icon).toBe("robot");
  expect(zzz.state.content.text).toBe("zZz");
  expect(icon.state.paint.opacity).toBe(0.55);
  expect(mouth.state.paint.opacity).toBe(0.55);
  const silent = mouth.snapshot().state.content.vectorCanvas;
  character.waveform([0, 128, 255]);
  expect(mouth.state.content.vectorCanvas).not.toEqual(silent);
  character.waveform(null).asleep(false);
  expect(mouth.state.content.vectorCanvas).toEqual(silent);
  expect(icon.state.paint.opacity).toBe(1);
  character.dispose();
});

test("mouth envelope stays closed at its tapered ends and symmetric around the center", () => {
  expect(mouthEnvelope([])).toEqual(mouthEnvelope(null));
  expect(mouthEnvelope([128, 128])).toEqual(mouthEnvelope(null));
  const points = mouthEnvelope([0, 255]);
  expect(points).toHaveLength(58);
  expect(points[0]).toEqual({ x: 0, y: 5.7 });
  expect(points[28]).toEqual({ x: 23, y: 5.7 });
  expect(points[14].y).toBeLessThan(1);
  for (let i = 0; i < 29; i++) {
    expect(points[i].x).toBe(points[57 - i].x);
    expect(points[i].y + points[57 - i].y).toBeCloseTo(13);
  }
});

test("reduced motion keeps the character still while speech and sleep still update", () => {
  const { environment, scheduler } = recordingEnvironment();
  const character = new AssistantCharacter();
  environment.mount(character);
  character.gesture("wave").asleep().waveform([255]);
  scheduler.advance(400);
  expect(character.childNodes[0].state.paint.transform).toEqual({ originX: 0.5, originY: 0.9 });
  expect(scheduler.pending).toBe(0);
  environment.dispose();
});
