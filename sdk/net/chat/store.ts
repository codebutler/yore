// The chat store, as Buzz reads and writes it: IM and room history (one
// IndexedDB, "yore-chat" — scopes `dm:<pubkey>` and `room:<slug>`), buddies
// and witnessed warnings. Room lines are written by the room coordinator
// (chat/internal/rooms.ts); IMs, buddies and warnings by Buzz. Not a Wren
// service: a program reaches room history through its ChatRoom.

export {
  addMessage,
  updateMessage,
  getMessage,
  messagesFor,
  pruneMessages,
  getBuddy,
  setBuddy,
  removeBuddy,
  allBuddies,
  recordWarning,
  warningsFor,
  type StoredMessage,
  type BuddyRecord,
  type WarningRecord,
} from "./internal/storage.ts";
