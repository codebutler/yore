import type { RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type { RichTextState } from "./rich-text-contract.ts";

/** The committed document of one revision, as a program reads it. */
export function richTextState(snapshot: RichWorkerSnapshot): RichTextState {
  const { source: html, root: tree } = snapshot.current;
  return {
    html,
    tree,
    at: snapshot.at,
    selection: snapshot.currentSelection,
    ...(snapshot.step ? { step: snapshot.step } : {}),
  };
}
