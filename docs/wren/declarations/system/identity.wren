// import "system/identity" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// Who this desktop's user is: the public key that signs what they send, their
// screen name and profile.
class Identity {
  // This user's public key, screen name and profile.
  static me() as IdentityCard

  // This user's public key, screen name and profile if the desktop has loaded
  // them, or null.
  static current() as IdentityCard or Null

  // Changes the user's screen name: what Buzz, Mail and the log-on panel
  // show.
  static setScreenName(name as String)

  // Changes the user's profile text (Buzz's Get Info shows it).
  static setProfile(text as String)

  // Changes the user's My Card: the contact card YoreNet tells everyone they
  // meet.
  static setCard(card as ContactCard)

  // Signs `message` as the user, returning a 128-digit hex BIP-340 Schnorr
  // signature.
  static sign(message as Bytes) as String

  // Whether `signature` (hex, as `sign` makes it) is `pubkey`'s signature of
  // `message` in this caller's context.
  static verify(pubkey as String, message as Bytes, signature as String) as Bool
}

// The public half of the identity: what a script may read.
class IdentityCard {
  // The public key, 64 hex digits: the stable id others know this user by.
  pubkey as String

  // The screen name, or null before the user has chosen one.
  screenName as String or Null

  // The profile text ("" when empty).
  profile as String

  // The user's My Card: what YoreNet tells the people they meet, and what
  // their address books keep current. Every field is empty until set.
  card as ContactCard
}

// A person's contact card: how to reach them, as they describe themselves.
class ContactCard {
  // The name they go by.
  name as String

  // A phone number, as they write it.
  phone as String

  // An email address.
  email as String

  // A postal address, one or more lines.
  address as String

  // A web address.
  website as String

  // Anything else they want others to know.
  note as String
}
