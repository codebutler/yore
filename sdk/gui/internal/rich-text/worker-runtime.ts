import { richScriptFormatState } from "./script-state.ts";
import { isRichEmbed } from "../../../platform/renderer/rich-text-embeds.ts";
import { richDecorationFormatState } from "./decoration-state.ts";
import { richLinkAt } from "./links.ts";
import { richListKind } from "./list-format.ts";
import { richParagraphFormatState } from "./paragraph-state.ts";
import type { RichSelectionFragment } from "./clipboard.ts";
import { richFontFormatState } from "./font-state.ts";
import type { OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { richSelectionPoints } from "./selection.ts";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import type { RichDocumentSnapshot } from "../../../platform/renderer/rich-editing-contract.ts";
import type { RichWorkerReply, RichWorkerRequest } from "./worker-contract.ts";

import type { WorkerScope } from "../../../platform/worker-scope.ts";

export function serveRichEditing(
  scope: WorkerScope<RichWorkerRequest, RichWorkerReply>,
): () => void {
  let owner: RichEditingSession | null = null;
  let active: RichWorkerRequest | null = null;
  const policy = wordProcessorPolicy((href) => {
    if (!active) throw new Error("Rich worker policy has no active request");
    const reply = new Int32Array(active.policyReply);
    Atomics.store(reply, 0, 0);
    scope.postMessage({ type: "policy", id: active.id, href });
    while (Atomics.load(reply, 0) === 0) Atomics.wait(reply, 0, 0);
    const verdict = Atomics.load(reply, 0);
    if (verdict === 3) throw new Error("Rich worker link policy failed");
    if (verdict !== 1 && verdict !== 2) throw new Error("Rich worker policy reply is invalid");
    return verdict === 2;
  });
  const offsets: OffsetMapOpts = {
    isEmbed: isRichEmbed,
  };
  function selectionIn(document: RichDocumentSnapshot, selection = document.selection) {
    return document.treeSelection ?? richSelectionPoints(document.root, selection, offsets);
  }
  function debug(
    request: RichWorkerRequest,
    phase: string,
    details: Record<string, unknown>,
  ): void {
    if (request.debug)
      scope.postMessage({
        type: "debug",
        id: request.id,
        phase,
        details: { at: performance.now(), ...details },
      });
  }
  return scope.onMessage((data) => {
    active = data;
    try {
      debug(data, "received", {
        operation: data.operation.type,
        command: data.operation.type === "open" ? undefined : data.operation.command.type,
        revision: owner?.snapshot().state.revision,
      });
      let selectionFragment: RichSelectionFragment | undefined;
      if (data.operation.type === "open") {
        if (owner) throw new Error("Rich worker already owns a document");
        owner = new RichEditingSession(data.operation.source, {
          policy,
          offsets,
        });
      } else {
        if (!owner) throw new Error("Rich worker has no document");
        if (data.operation.type === "input") {
          owner.input(data.operation.command, data.operation.readOnly);
        } else
          selectionFragment = owner.apply(
            {
              session: owner.snapshot().session,
              baseRevision: data.operation.baseRevision,
              command: data.operation.command,
            },
            data.operation.readOnly,
          ).selectionFragment;
      }
      const currentOwner = owner;
      debug(data, "mutated", { revision: currentOwner.snapshot().state.revision });
      const value = currentOwner.snapshot();
      debug(data, "snapshot", {
        revision: value.state.revision,
        textLength: value.state.text.length,
      });
      scope.postMessage({
        type: "result",
        id: data.id,
        ok: true,
        snapshot: {
          state: value.state,
          ...(selectionFragment ? { selectionFragment } : {}),
          typingFont: value.typingFont,
          scriptFormat: richScriptFormatState(value.presentation, value.typingFont, offsets),
          decorationFormat: richDecorationFormatState(
            value.presentation,
            value.typingFont,
            offsets,
          ),
          fontFormat: richFontFormatState(value.presentation, value.typingFont, offsets),
          link: richLinkAt(value.presentation, value.state.selection.focus, offsets),
          listKind: richListKind(value.presentation, offsets),
          paragraphFormat: richParagraphFormatState(value.presentation, offsets),
          selection: selectionIn(value.presentation, value.state.selection),
          at: value.at,
          currentSelection: selectionIn(value.document.current),
          current: value.document.current,
          presentation: value.presentation,
          history: {
            undo: value.document.undo.map(({ id, label }) => ({ id, label })),
            redo: [...value.document.redo].reverse().map(({ id, label }) => ({ id, label })),
          },
          step: value.step,
          undo: value.document.undo.map((entry) => entry.label),
          redo: value.document.redo.map((entry) => entry.label),
        },
      });
      debug(data, "replied", { revision: value.state.revision });
    } catch (error) {
      debug(data, "failed", { error: String(error) });
      scope.postMessage({ type: "result", id: data.id, ok: false, error });
    } finally {
      active = null;
    }
  });
}
