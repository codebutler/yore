/** Diagnostic only: expose the desktop's existing GL backing as a browser
 * layer, omitting its output clear and copy. Input stays on the original transparent
 * canvas. Desktop capture still sees that empty canvas, so this is NOT a
 * production presentation mode. Install before a viewport resize; reload to
 * remove it. Navigation/inspection remain under agent-browser. */
export function installDirectPresentationProbe() {
  const host = document.querySelector("#yore-skia-desktop");
  if (!(host instanceof HTMLCanvasElement)) throw new Error("No Skia desktop");
  if (globalThis.directPresentationProbe) throw new Error("Probe already installed");
  // All originals retain their call receiver; this diagnostic ends on navigation.
  // oxlint-disable-next-line typescript/unbound-method
  const context = HTMLCanvasElement.prototype.getContext;
  // oxlint-disable-next-line typescript/unbound-method
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  // oxlint-disable-next-line typescript/unbound-method
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  /** @type {HTMLCanvasElement|null} */
  let backing = null;
  const stats = { version: 2, backings: 0, omittedClears: 0, omittedCopies: 0 };
  globalThis.directPresentationProbe = stats;
  HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
    const result = context.call(this, kind, ...args);
    if (
      result &&
      (kind === "webgl2" || kind === "webgl") &&
      this !== host &&
      !this.isConnected &&
      this.width === host.width &&
      this.height === host.height
    ) {
      backing?.remove();
      backing = this;
      backing.style.cssText = host.style.cssText;
      backing.style.pointerEvents = "none";
      backing.setAttribute("aria-hidden", "true");
      host.before(backing);
      stats.backings++;
    }
    return result;
  };
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
    if (this.canvas === host && source === backing) {
      stats.omittedCopies++;
      return;
    }
    draw.call(this, source, ...args);
  };
  CanvasRenderingContext2D.prototype.clearRect = function (...args) {
    // Resizing already cleared the input canvas. Updating that transparent
    // canvas every frame could itself affect compositor scheduling.
    if (this.canvas === host && backing) {
      stats.omittedClears++;
      return;
    }
    clear.apply(this, args);
  };
}
