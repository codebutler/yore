// A contact card: what a user publishes about themselves on YoreNet (their
// My Card) and what an address book keeps of someone else's. Pure and
// headless: identity stores one, presence carries one in its signed hello,
// contacts keeps the last one each linked person published.

/** A person's contact card: how to reach them, as they describe themselves. */
export interface ContactCard {
  /** The name they go by. */
  readonly name: string;
  /** A phone number, as they write it. */
  readonly phone: string;
  /** An email address. */
  readonly email: string;
  /** A postal address, one or more lines. */
  readonly address: string;
  /** A web address. */
  readonly website: string;
  /** Anything else they want others to know. */
  readonly note: string;
}

/** Each field's longest length: a card rides every presence hello, so it
 *  stays small whatever a peer sends. */
export const CONTACT_CARD_LIMITS: Readonly<Record<keyof ContactCard, number>> = {
  name: 80,
  phone: 40,
  email: 120,
  address: 240,
  website: 200,
  note: 500,
};

const FIELDS = Object.keys(CONTACT_CARD_LIMITS) as (keyof ContactCard)[];

/** A card with every field empty. */
export const EMPTY_CONTACT_CARD: ContactCard = Object.freeze({
  name: "",
  phone: "",
  email: "",
  address: "",
  website: "",
  note: "",
});

/** A card from anything: each field a trimmed string cut to its limit, a
 *  missing or non-string field empty. Null when `value` is not an object. */
export function cleanContactCard(value: unknown): ContactCard | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const field of FIELDS) {
    const raw = source[field];
    out[field] = typeof raw === "string" ? raw.trim().slice(0, CONTACT_CARD_LIMITS[field]) : "";
  }
  return out as unknown as ContactCard;
}

/** Whether a peer's card is well formed: an object of string fields, each
 *  within its limit, and no other field. A hello carrying anything else is
 *  refused rather than repaired. */
export function isContactCard(value: unknown): value is ContactCard {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  for (const key of Object.keys(source)) if (!(key in CONTACT_CARD_LIMITS)) return false;
  return FIELDS.every((field) => {
    const raw = source[field];
    return typeof raw === "string" && raw.length <= CONTACT_CARD_LIMITS[field];
  });
}

/** Whether every field is empty: an empty card is not published. */
export function isEmptyContactCard(card: ContactCard): boolean {
  return FIELDS.every((field) => card[field] === "");
}

/** Whether two cards say the same. */
export function sameContactCard(a: ContactCard | null, b: ContactCard | null): boolean {
  if (!a || !b) return a === b;
  return FIELDS.every((field) => a[field] === b[field]);
}
