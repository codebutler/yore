// The letter a compose window holds, as a value: what autosave writes to
// Drafts and what Send queues. Pure (bun-tested). `kind` comes only from
// the draft the window reopened, as the mail service vouches for it (Atlas
// saves its "atlas-directions" draft and hands Mail its id), and travels
// with the letter so the recipient's Mail previews it with that card.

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
