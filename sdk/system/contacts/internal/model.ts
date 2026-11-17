export interface AddressBookCard {
  id: string;
  title: string;
  body: string;
  buddiesPubkey?: string;
  mailPubkey?: string;
  createdAt?: number;
  updatedAt?: number;
}

function isCard(value: unknown): value is AddressBookCard {
  if (value === null || typeof value !== "object") return false;
  if (
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("title" in value) ||
    typeof value.title !== "string" ||
    !("body" in value) ||
    typeof value.body !== "string"
  )
    return false;
  if ("buddiesPubkey" in value && typeof value.buddiesPubkey !== "string") return false;
  if ("mailPubkey" in value && typeof value.mailPubkey !== "string") return false;
  if ("createdAt" in value && typeof value.createdAt !== "number") return false;
  if ("updatedAt" in value && typeof value.updatedAt !== "number") return false;
  return true;
}

/** Preserve valid stored cards verbatim. Refuse a corrupt card before indexing
 * or saving, rather than presenting a partial deck that could overwrite it. */
export function parseAddressBook(body: string | undefined): AddressBookCard[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body || '{"cards":[]}');
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || !("cards" in parsed) || !Array.isArray(parsed.cards))
    return [];
  const cards: unknown[] = parsed.cards;
  if (!cards.every(isCard)) throw new Error("Invalid address book card");
  return cards;
}
