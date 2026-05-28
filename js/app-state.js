// Type-safe wrapper around localStorage. Replaces the scatter of raw
// localStorage.getItem / parseInt / try-catch / default-value boilerplate
// across every app. Each accessor takes a defaultValue, returns the
// correct type, and silently no-ops on quota / private-mode failures.
//
//   storage.getBool('cb-muted');                 // false if absent
//   storage.getNumber('cb-volume', 0.8);         // 0.8 if absent
//   storage.getJson('cb-hybrid-channels:f', []); // [] if absent
//   storage.setBool('cb-muted', true);
//
// We don't auto-namespace (cb-foo-bar etc.) — the codebase already uses
// flat cb-* keys consistently and changing them would invalidate the
// user's saved state for no clear win.

function safeGet(k) {
  try {
    return localStorage.getItem(k);
  } catch (e) {
    return null;
  }
}
function safeSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch (e) {
    /* quota / private mode */
  }
}
function safeRemove(k) {
  try {
    localStorage.removeItem(k);
  } catch (e) {}
}

export const storage = {
  // Raw string accessors — return defaultValue if the key is absent.
  get(key, defaultValue = null) {
    const v = safeGet(key);
    return v === null ? defaultValue : v;
  },
  set(key, value) {
    safeSet(key, String(value));
  },
  remove(key) {
    safeRemove(key);
  },

  // Boolean — stored as '1' / '0' for compactness; '0' / '' / 'false' all
  // read as false so legacy data round-trips cleanly.
  getBool(key, defaultValue = false) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    return v === "1" || v === "true";
  },
  setBool(key, value) {
    safeSet(key, value ? "1" : "0");
  },

  // Number — defaults if absent or unparseable.
  getNumber(key, defaultValue = 0) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : defaultValue;
  },
  setNumber(key, value) {
    safeSet(key, String(value));
  },

  // JSON — defaults if absent or malformed.
  getJson(key, defaultValue = null) {
    const v = safeGet(key);
    if (v === null) return defaultValue;
    try {
      return JSON.parse(v);
    } catch (e) {
      return defaultValue;
    }
  },
  setJson(key, value) {
    safeSet(key, JSON.stringify(value));
  },
};
