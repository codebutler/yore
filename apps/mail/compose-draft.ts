// The letter a compose window holds, as a value: what autosave writes to
// Drafts and what Send queues. Pure (bun-tested). `kind` comes from the
// program that opened the window (`openCompose({ kind })`, Atlas's
// "atlas-directions") or from the draft it reopened, and travels with the
// letter so the recipient's Mail previews it with that program's card.

import type { MailDraft } from "../../sdk/system/mail.ts";

export interface ComposeFields {
  msgId: string;
  to: string;
  subject: string;
  body: string;
  kind: string | null;
}

export function composeDraft(fields: ComposeFields): MailDraft {
  return {
    msgId: fields.msgId,
    to: fields.to || "",
    subject: fields.subject || "",
    body: fields.body || "",
    ...(fields.kind ? { kind: fields.kind } : {}),
  };
}
