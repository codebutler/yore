# Cards

An address book of contact cards — a rolodex of the people you know.

## Browsing

- Use the **Previous** and **Next** arrows to flip through cards, or type
  a letter into **Jump to letter…** to skip ahead.
- The list on the left shows every card; click one to open it.

## Editing a card

- **Add Card** creates a new contact; **Delete Card** removes the current
  one.
- Each card has a title (the person's name), free-form notes, and two
  optional keys: a **Buzz** key and a **Mail** key (64 hex characters
  each) that link the card to that person on the network.

## Reaching people

- When a card has the right key, its buttons light up: **Send Mail** opens
  Mail, **Chat (live)** starts a Buzz IM, **Message** opens a Chirp Nostr
  DM, and the **Copy** buttons put the key on your clipboard.
- The dot next to the title shows whether that contact is currently
  online (Buzz presence).

## Scripting

Cards can be driven from scripts — see the
[Scripting Reference](help://scripting-ref) for its `openContact` and
`addContact` verbs.
