/**
 * The system's own view of a signed proof: it verifies the signature again
 * and shows the signer's key and the signed payload.
 *
 * A program passes the proof itself (a letter's, from `Mail.proofFor`),
 * never a verification result of its own, so what the user reads is what
 * the system checked.
 *
 * @example
 * ```wren
 * import "system/mail" for Mail
 * import "system/proof-inspector" for ProofInspector
 * var inbox = Mail.list("Inbox")
 * if (inbox.count > 0) {
 *   var proof = Mail.proofFor(inbox[0].id)
 *   if (proof != null) ProofInspector.inspectProof(proof)
 * }
 * ```
 *
 * @wren-service
 */
import { Box, CodeEditor, Color, Text } from "../gui/toolkit.ts";
import { customDialog } from "./dialog.ts";
import { verifyProof, type SignedProof } from "./proof.ts";

/** Opens the system's view of a signed proof (verified again here) and waits until it is closed. */
export async function inspectProof(proof: SignedProof | string): Promise<void> {
  const result = await verifyProof(proof);
  const body = new Box().flexCol().gap(8).grow().minW(0).minH(0);
  body.child(
    new Text(result.valid ? "Signature verified" : `Signature invalid: ${String(result.reason)}`)
      .foreground(result.valid ? Color.success : Color.danger)
      .weight(700),
  );
  if (result.signer) body.child(new Text(`Signer key: ${result.signer}`).wordBreak("break-all"));
  const formatted = result.payload
    ? JSON.stringify(result.payload, null, 2)
    : result.payloadText || "(unavailable)";
  const editor = new CodeEditor()
    .language("json")
    .doc(formatted)
    .readOnly(true)
    .lineNumbers()
    .lineWrap()
    .grow()
    .minH(80)
    .border(Color.accent.withOpacity(0.55));
  body.child(new Text("Signed payload").weight(700));
  body.child(editor);
  body.child(
    new Text(
      result.valid
        ? "A valid signature proves control of this key, not a screen name or delivery."
        : "Verification failed. Treat this payload as untrusted.",
    ),
  );
  await customDialog({
    title: "Signature Inspector",
    body,
    okLabel: "Close",
    cancel: false,
    growBody: true,
    resize: { width: 680, height: 480, minWidth: 460, minHeight: 320 },
  }).result();
}
