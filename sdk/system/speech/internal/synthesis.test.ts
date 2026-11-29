import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createSynthesis } from "./synthesis.ts";
import { VOICE_ENGINES } from "./voices/index.ts";

test("every offline voice renders finite non-silent PCM in the shared worker", async () => {
  const synth = createSynthesis();
  try {
    for (const voice of VOICE_ENGINES) {
      const result = await synth.render(voice.id, "Hello from Yore.");
      expect(result, voice.id).not.toBeNull();
      expect(
        requireFixture(result, "synthesis.test.ts:11: expected result").pcm.length,
      ).toBeGreaterThan(100);
      expect(
        requireFixture(result, "synthesis.test.ts:12: expected result").pcm.every(Number.isFinite),
      ).toBe(true);
      expect(
        requireFixture(result, "synthesis.test.ts:13: expected result").pcm.some(
          (x) => Math.abs(x) > 0.001,
        ),
      ).toBe(true);
      expect(requireFixture(result, "synthesis.test.ts:14: expected result").energy[256]).toBe(1);
    }
  } finally {
    await synth.dispose();
  }
}, 120_000);

test("pending cancellation settles and isolated voice configurations survive replacement", async () => {
  const a = createSynthesis(),
    b = createSynthesis();
  try {
    const cancelled = a.render("flite", "cancel this");
    a.cancel();
    expect(await cancelled).toBeNull();
    const [one, two] = await Promise.all([
      a.render("sam", "Hello."),
      b.render("sam-elf", "Hello."),
    ]);
    expect(requireFixture(one, "synthesis.test.ts:32: expected one").pcm).not.toEqual(
      requireFixture(two, "synthesis.test.ts:32: expected two").pcm,
    );
    const again = await a.render("sam", "Hello.");
    expect(requireFixture(again, "synthesis.test.ts:34: expected again").pcm).toEqual(
      requireFixture(one, "synthesis.test.ts:34: expected one").pcm,
    );
  } finally {
    await Promise.all([a.dispose(), b.dispose()]);
  }
  {
    expect(a.render("sam", "closed")).rejects.toThrow("disposed");
    await Promise.resolve();
  }
});
