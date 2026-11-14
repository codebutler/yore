/** @typedef {{x:number,y:number,left:number,top:number,right:number,bottom:number,width:number,height:number}} BrowserBox */
/** @typedef {{root:(element:Element|null|undefined)=>Element|ShadowRoot|null,box:(rect:DOMRectReadOnly)=>BrowserBox}} BrowserInspection */

/** Install only in the test document before navigation; no application API is changed. */
export function installBrowserInspection() {
  /** The before arm may expose its own root. Current frames own a direct body.
   * Never select a nested window's or unrelated descendant's shadow root.
   * @param {Element|null|undefined} element @returns {Element|ShadowRoot|null} */
  const root = (element) => {
    if (!element) return null;
    const legacy = /** @type {unknown} */ (Reflect.get(element, "$root"));
    if (legacy instanceof Element || legacy instanceof ShadowRoot) return legacy;
    if (element.matches(".yore-window")) {
      const body = [...element.children].find((child) =>
        child.classList.contains("yore-window-body"),
      );
      if (body?.shadowRoot) return body.shadowRoot;
    }
    return element.shadowRoot ?? element;
  };
  /** Return the same eight enumerable numeric fields as DOMRect.toJSON.
   * @param {DOMRectReadOnly} rect @returns {BrowserBox} */
  const box = (rect) => {
    const { x, y, left, top, right, bottom, width, height } = rect;
    return { x, y, width, height, top, right, bottom, left };
  };
  window.__pcE2E = { root, box };
}
