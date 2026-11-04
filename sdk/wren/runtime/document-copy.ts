// A document's copy, constructed: the host has made its run id for one file
// (an opened file or a shared document), and the program's next copy of the
// document form takes it (newCopySource, WrenchForms_.claim_). This is the
// one place that decides what a failed construction leaves behind, so the
// runtime's two openers (runtime.ts) and its tests run the same steps.
//
// Pure over injected steps: no VM, window or file here.

import type { ErrorReport } from "./run-bridge.ts";
import { newCopySource, wrenString, type CopyDocument } from "./prelude.ts";

export interface DocumentCopySteps {
  /** Run Wren in the program (dispatching its events, as an open does). */
  interpret(source: string): Promise<{ rc: number; reports: readonly ErrorReport[] }>;
  /** Report the construction's runtime error (`where` names the open). */
  reportRuntime(report: ErrorReport): Promise<void>;
  /** Whether a Wren object took run id `id` (its Form told the host). */
  adopted(id: string): boolean;
  /** Forget run id `id`'s run form: nothing will show it. */
  drop(id: string): void;
  /** Close the file (or the session) the copy was made for. */
  close(): void | Promise<void>;
}

/** Construct the document form's copy for run id `id`. True when the
 *  program took it; false when its construction failed before it did, and
 *  then nothing of it is left: its claim on the id (WrenchForms_.unclaim_),
 *  its run form and its file. */
export async function constructDocumentCopy(
  steps: DocumentCopySteps,
  copy: {
    readonly formName: string;
    readonly docId: string;
    readonly id: string;
    readonly document?: CopyDocument;
  },
): Promise<boolean> {
  const { rc, reports } = await steps.interpret(
    newCopySource(copy.formName, {
      docId: copy.docId,
      fid: copy.id,
      ...(copy.document ? { document: copy.document } : {}),
    }),
  );
  if (rc !== 0) {
    const runtime = reports.find((r) => r.kind === "runtime");
    if (runtime) await steps.reportRuntime(runtime);
  }
  if (steps.adopted(copy.id)) return true;
  // The half-made object its constructor claimed the id with is never used:
  // let it go.
  await steps.interpret(`WrenchForms_.unclaim_(${wrenString(copy.id)})`);
  steps.drop(copy.id);
  await steps.close();
  return false;
}
