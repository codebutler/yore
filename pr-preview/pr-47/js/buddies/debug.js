// Diagnostic logging for the Talk app. Routes through console.debug so
// you can filter the dev-tools console to just our chatter
// ("[Buddies]" in the filter box). Important state-transition events go
// through console.log so they show without filtering.

const PREFIX = "[Buddies]";

export function log(...args) {
  console.log(PREFIX, ...args);
}
export function dbg(...args) {
  console.debug(PREFIX, ...args);
}
export function warn(...args) {
  console.warn(PREFIX, ...args);
}
export function err(...args) {
  console.error(PREFIX, ...args);
}

// Short hex preview used when dumping pubkeys. 12 chars is enough to
// uniquely identify a peer in a small chat without flooding the log.
export function shortPub(hex) {
  if (!hex || typeof hex !== "string") return "?";
  return hex.length > 16 ? hex.slice(0, 8) + "…" + hex.slice(-4) : hex;
}

// Crude size estimate for action payloads — useful to spot fat messages.
export function payloadSize(p) {
  try {
    return JSON.stringify(p).length;
  } catch {
    return -1;
  }
}

// State dumper. Installed onto window when the chat boots so users (or
// support) can call `__talkDiag()` from the console and paste the result.
export function installDumper(getState) {
  if (typeof window === "undefined") return;
  window.__talkDiag = () => {
    const s = getState();
    console.log(PREFIX, "diag dump:", s);
    return s;
  };
}
