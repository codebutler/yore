// What shows a question whose answer gives a permission, by kind and not by
// name. Only whoever is at the computer answers one: where input comes in, what
// another computer sends, or a program that may use the mouse and the keyboard,
// is let through to nothing that is marked here.
import type { Widget } from "../../../gui/toolkit.ts";
import { askingPermission } from "../../../platform/permission-questions.ts";
import type { WidgetId } from "../../../platform/renderer/widget-id-contract.ts";

/** Each, and what takes it away unanswered where whoever asked wants to know. */
const marked = new Map<WidgetId, (() => void) | undefined>();

/** Whether what `root` shows gives a permission. */
export const asksPermission = (root: WidgetId): boolean => marked.has(root);

/** Someone who does not sit here takes away what `root` asks, unanswered. False
 *  when whoever asked makes no difference between that and a no. */
export function takeQuestionAway(root: WidgetId): boolean {
  const takenAway = marked.get(root);
  takenAway?.();
  return takenAway !== undefined;
}

/** Marks `root`, which `shown` is or has, for as long as that lives. It shows
 *  once this resolves: whoever has to know, knows then. */
export async function markPermission(
  shown: Widget,
  root: WidgetId,
  takenAway?: () => void,
): Promise<void> {
  const life = { gone: false };
  let over = () => {};
  marked.set(root, takenAway);
  shown.own(() => {
    life.gone = true;
    marked.delete(root);
    over();
  });
  const told = askingPermission();
  if (!told) return;
  const release = await told;
  if (life.gone) release();
  else over = release;
}
