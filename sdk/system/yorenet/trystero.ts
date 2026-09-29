// The raw YoreNet fabric for the apps not yet on sdk/net/rooms.ts: Doom,
// Chopper and Wire (binary payloads and the presence protocol over a raw
// room, which Rooms does not carry yet) and Buzz (the SELF loopback its chat
// actions send to). A public module that is not a @wren-service — the
// precedent is sdk/system/dialog/custom.ts — so Wren never sees Trystero.
// It is deleted once those apps move onto Rooms (G6b-2b).

export { getTrystero, SELF } from "./internal/fabric.ts";
