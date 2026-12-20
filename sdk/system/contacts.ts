// Contacts: the address book's public face, the same API in TypeScript and
// Wren. The file, its copy and its one writer are contacts/internal/book.ts;
// follow.ts keeps linked cards current from YoreNet presence. Cards is its
// editor; Buzz and Mail file a person with `upsert` and look them up by key.

/**
 * The address book: the people this user keeps cards on, each kept current from YoreNet.
 *
 * A card is filed under a title with private notes. Linked to a person's
 * YoreNet key, it also keeps what that person publishes about themselves
 * (their My Card, see `Identity.setCard`): whenever they are online, the
 * card's `published` copy follows their changes, so a phone number they
 * change is the one this user has. `cards` is every card, kept current.
 *
 * The address book is a file in the user's Library, like any other, so a
 * program reads and changes it without being asked.
 *
 * @example
 * ```wren
 * import "system/contacts" for Contacts
 * var card = Contacts.upsert({"title": "Grace Hopper", "body": "COBOL"})
 * System.print(Contacts.findById(card.id).title) //> Grace Hopper
 * Contacts.remove(card.id)
 * ```
 *
 * @wren-service
 */

export {
  TOPIC_CONTACTS,
  cards,
  load,
  upsert,
  remove,
  getAll,
  findById,
  findByPubkey,
  isKey,
  normalizeKey,
  type ContactUpdate,
} from "./contacts/internal/book.ts";
export type { AddressBookCard } from "./contacts/internal/model.ts";
