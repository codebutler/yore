// import "system/contacts" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record ContactUpdate {
  id as String or Null
  title as String or Null
  body as String or Null
  pubkey as String or Null
}

// The address book: the people this user keeps cards on, each kept current
// from YoreNet.
class Contacts {
  // The bus topic the address book's cards are published on.
  static TOPIC_CONTACTS = "yore.contacts.cards"

  // Every card in the address book, kept current: a bus property, so a Wren
  // program hears `onCardsChange` and a worker realm sees main's.
  static cards as List(of AddressBookCard) // read-only

  // Fires each time cards changes, for as long as the program runs.
  static onCardsChange(fn as Fn(CardsChangeEvent))

  // Every card, reading the file the first time.
  static load() as List(of AddressBookCard)

  // Adds a card, or changes the one `update.id` names.
  static upsert(update as ContactUpdate) as AddressBookCard

  // Removes the card with this id (a card it does not hold is left alone).
  static remove(cardId as String)

  // Every card, as last loaded.
  static getAll() as List(of AddressBookCard)

  // The card with this id, or null.
  static findById(id as String) as AddressBookCard or Null

  // The card linked to this YoreNet key, or null.
  static findByPubkey(pubkey as String) as AddressBookCard or Null

  // Whether `hex` is a YoreNet key: 64 hex digits.
  static isKey(hex as String) as Bool

  // A YoreNet key as stored: trimmed, lowercased, no spaces.
  static normalizeKey(raw as String) as String
}

// One card in the address book: a person, as this user files them.
class AddressBookCard {
  // The card's id, stable for its life.
  id as String

  // The name it is filed under.
  title as String

  // Private notes about the person (never published).
  body as String

  // The person's YoreNet key (64 hex digits), when the card is linked.
  pubkey as String or Null

  // What the person last published about themselves (their My Card, its name
  // their screen name when they gave none), kept current while they are
  // online. Absent until they are first seen.
  published as ContactCard or Null

  // When `published` last changed, in milliseconds since 1970.
  publishedAt as Num or Null

  // When the card was made, in milliseconds since 1970.
  createdAt as Num or Null

  // When the card was last changed, in milliseconds since 1970.
  updatedAt as Num or Null
}

// What a change of Contacts.cards carries.
class CardsChangeEvent {
  // The new value.
  value as List(of AddressBookCard)

  // The value before the change.
  previous as List(of AddressBookCard) or Null
}
