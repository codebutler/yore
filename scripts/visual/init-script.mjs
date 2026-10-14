// The page init script shared by the agent-browser visual harnesses
// (capture-shell.mjs and parity/capture-web.mjs): pins the clock and the RNG,
// suppresses the saver/welcome chrome and records page errors, so two
// captures of one scene see the same content.

export function initScript() {
  return `(() => {
  const NativeDate = Date;
  const epoch = NativeDate.UTC(2003, 8, 1, 9, 0, 0, 0);
  class VisualDate extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : [epoch]));
    }
    static now() {
      return epoch;
    }
  }
  globalThis.Date = VisualDate;
  let navigationSeed = 0;
  try {
    navigationSeed = Number(sessionStorage.getItem("pc.visual.navigation-seed") || "0");
    sessionStorage.setItem("pc.visual.navigation-seed", String(navigationSeed + 1));
  } catch {}
  let randomState = (0x950c0de ^ Math.imul(navigationSeed + 1, 0x9e3779b9)) >>> 0;
  const randomByte = () => {
    randomState ^= randomState << 13;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    return randomState & 0xff;
  };
  // The parity harness reseeds before each scene so a renderer that cannot
  // reload between scenes (native) draws the same random stream per scene.
  globalThis.__pcVisualReseed = (seed) => {
    randomState = (0x950c0de ^ Math.imul(seed + 1, 0x9e3779b9)) >>> 0;
  };
  try {
    Object.defineProperty(globalThis.crypto, "getRandomValues", {
      configurable: true,
      value(array) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        for (let index = 0; index < bytes.length; index++) bytes[index] = randomByte();
        return array;
      },
    });
  } catch {}
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      value() {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
        return [hex.slice(0, 4).join(""), hex.slice(4, 6).join(""), hex.slice(6, 8).join(""), hex.slice(8, 10).join(""), hex.slice(10).join("")].join("-");
      },
    });
  } catch {}
  try {
    localStorage.setItem("yore.saver.disabled", "1");
    localStorage.setItem("yore.welcome.disabled", "1");
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
  const pageErrors = [];
  const recordPageError = (message) => {
    if (pageErrors.length < 20) pageErrors.push(String(message));
  };
  addEventListener("error", (event) => {
    if (event.error) recordPageError(event.error.stack || event.error.message || event.error);
  });
  addEventListener("unhandledrejection", (event) => {
    recordPageError(event.reason?.stack || event.reason?.message || event.reason);
  });
  globalThis.__pcVisualPageErrors = pageErrors;
})();`;
}
