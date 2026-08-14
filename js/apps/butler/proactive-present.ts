import type { ButlerDriver } from "./butler-window.ts";
import type { TipPresentation } from "./proactive-tips.ts";

type ProactiveDriver = Pick<ButlerDriver, "speak" | "showTipBalloon">;

export type PresentProactiveTipOpts = {
  driver: ProactiveDriver | null | undefined;
  tip: TipPresentation;
  speak: boolean;
  onChoice: (choiceId: string, dontShowAgain: boolean) => void;
  onSpeakError?: (error: unknown) => void;
};

export async function presentProactiveTip({
  driver,
  tip,
  speak,
  onChoice,
  onSpeakError,
}: PresentProactiveTipOpts): Promise<void> {
  if (speak) {
    try {
      await driver?.speak(tip.text);
    } catch (error) {
      onSpeakError?.(error);
    }
  }
  driver?.showTipBalloon({
    prompt: tip.text,
    choices: tip.choices.map((c) => ({ id: c.id, label: c.label })),
    onChoice,
  });
}
