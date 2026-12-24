// The notice of a document that was not saved before its app ended. It belongs to
// no window and no app: those are gone.
import { notify } from "../../notify.ts";
import { notSavedText } from "./save-failure.ts";

export function tellNotSaved(name: string, outcome: "failed" | "late"): void {
  notify(notSavedText(name, outcome), { title: "Not Saved", timeout: 0 });
}
