/** @import {GeckoThemeContext} from "./lib/gecko-probe-types.ts" */
import { z } from "zod";
const controlSchema = z.looseObject({
  color: z.string(),
  background: z.string(),
  border: z.string(),
  borderStyle: z.string(),
  radius: z.string(),
  font: z.string(),
  accent: z.string(),
});
const stylesSchema = z.looseObject({
  text: controlSchema,
  check: controlSchema,
  range: controlSchema,
  authored: controlSchema,
  frame: z.string(),
  shadow: z.string(),
  state: z.looseObject({
    value: z.string(),
    start: z.number().nullable(),
    end: z.number().nullable(),
    focused: z.string(),
  }),
});
const paletteSchema = z.looseObject({
  foreground: z.string(),
  accent: z.string(),
  input: z.string(),
});
const popupSchema = z.looseObject({ hash: z.number(), width: z.number(), height: z.number() });
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";

/** Inspect privileged popup styles only after the normal page-flow assertions.
 * The trusted driver navigates the tested parent engine to its own chrome
 * resource; no privileged entry point is added to web content or the app. */
/** @param {Pick<GeckoThemeContext,"evaluate"|"check">} context */
export async function inspectPopupTheme({ evaluate, check }) {
  const script = `JSON.stringify((()=>{
    const {SelectParent}=ChromeUtils.importESModule('resource://gre/modules/EmbedSelect.sys.mjs');
    const d=Object.getOwnPropertyDescriptor(SelectParent.prototype,'_document').get.call({});
    const family=e=>d.defaultView.getComputedStyle(e).fontFamily;
    const items=[...d.querySelectorAll('menuitem')];
    return {popup:family(d.querySelector('menupopup')),first:family(items[0]),authored:family(items.at(-1))};
  })())`;
  const fonts = z.looseObject({ popup: z.string(), first: z.string(), authored: z.string() }).parse(
    evaluate(`(async()=>{
    const g=globalThis.geckoProbeParentEngine || geckoProbeEngine;
    await g.load('chrome://geckoembed/content/select.xhtml');
    return JSON.parse(await g.evalChrome(${JSON.stringify(script)}));
  })()`),
  );
  check(
    "native popup defaults use Yore typography",
    fonts.popup.includes("VT323") && fonts.first.includes("VT323"),
    fonts,
  );
  check("native popup retains page-authored option typography", fonts.authored === "serif", fonts);
  await Promise.resolve();
}

/** Real-engine checks shared by each GL/JIT case; baseline mode captures old defaults. */
/** @param {GeckoThemeContext} context */
export async function probeTheme({
  evaluate,
  guest,
  guestPredicate,
  until,
  command,
  check,
  clickGuest,
  fillHostTextbox,
  waitForSurface,
  out,
  scenario,
  baseline,
}) {
  const fixture = readFileSync(new URL("./fixtures/gecko-forms.html", import.meta.url), "utf8");
  // Keep the entire gallery visible in both reference and themed captures.
  const corner = z.looseObject({ x: z.number(), y: z.number() }).parse(
    evaluate(`(()=>{
    let node=geckoProbeEngine.canvas;
    while(node) {
      const w=node.closest?.('.yore-window[app="surf"]');
      if(w) { const r=w.getBoundingClientRect(); return {x:r.right-3,y:r.bottom-3}; }
      node=node.getRootNode().host;
    }
  })()`),
  );
  command(["mouse", "move", String(corner.x), String(corner.y)]);
  command(["mouse", "down"]);
  command(["mouse", "move", String(corner.x), "820"]);
  command(["mouse", "up"]);
  await until(guestPredicate("innerHeight > 620"), 8000);
  evaluate(`(async()=>{
    const files=await import('/sdk/system/files.ts');
    await files.writeText('/Home/Documents/gecko-forms.html', ${JSON.stringify(fixture)});
    return true;
  })()`);
  command(["set", "media", "light"]);
  evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('blue'), true))");
  fillHostTextbox("file:///Home/Documents/gecko-forms.html");
  command(["find", "role", "button", "click", "--name", "Go", "--exact"]);
  await until(guestPredicate("document.title === 'Gecko form defaults'"), 15000);
  await waitForSurface();
  const styles = `(()=>{
    const ids=['text','check','range','authored'];
    const result=Object.fromEntries(ids.map(id=>{
      const s=getComputedStyle(document.getElementById(id));
      return [id,{color:s.color,background:s.backgroundColor,border:s.borderTopColor,borderStyle:s.borderTopStyle,radius:s.borderTopLeftRadius,font:s.fontFamily,accent:s.accentColor}];
    }));
    result.frame=getComputedStyle(document.querySelector('iframe').contentDocument.querySelector('input')).color;
    result.shadow=getComputedStyle(document.querySelector('#shadow').shadowRoot.querySelector('input')).color;
    result.state={value:document.querySelector('#text').value,start:document.querySelector('#text').selectionStart,end:document.querySelector('#text').selectionEnd,focused:document.activeElement.id};
    return result;
  })()`;
  await until(
    guestPredicate("!!document.querySelector('iframe').contentDocument.querySelector('input')"),
  );
  if (baseline) {
    command(["screenshot", join(out, `${scenario}-forms-before.png`)]);
    return;
  }
  check(
    "theme-aware engine API is present",
    evaluate("typeof geckoProbeEngine.setTheme === 'function'"),
  );
  /** @param {string} mode @param {string} accent */
  const palette = (mode, accent) =>
    paletteSchema.parse(
      evaluate(`import('/sdk/platform/theme-palette.ts').then(m=>{
    const p=m.themePalette(${JSON.stringify(mode)},${JSON.stringify(accent)});
    return Object.fromEntries(Object.entries(p).map(([name,color])=>[name,'rgb('+color.rgb.join(', ')+')']));
  })`),
    );
  /** @param {string} expected */
  const waitColor = (expected) =>
    until(
      guestPredicate(
        `getComputedStyle(document.querySelector('#text')).color === ${JSON.stringify(expected)}`,
      ),
      8000,
    );
  /** @param {Uint8Array} pixels */
  const pinkPixels = (pixels) => {
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i] === 255 && pixels[i + 1] === 230 && pixels[i + 2] === 240) count++;
    return count;
  };
  const blue = palette("light", "blue");
  await waitColor(blue.foreground);
  const initial = stylesSchema.parse(guest(styles));
  check(
    "Yore default fields, checks, ranges, iframe, and shadow controls",
    initial.text.accent === blue.accent &&
      initial.check.accent === blue.accent &&
      initial.range.accent === blue.accent &&
      initial.frame === blue.foreground &&
      initial.shadow === blue.foreground,
    initial,
  );
  await until(guestPredicate("document.fonts.check('16px VT323')"), 8000);
  check(
    "Yore UI font loaded in Gecko",
    guest(
      "document.fonts.check('16px VT323') && getComputedStyle(document.querySelector('#text')).fontFamily.includes('VT323')",
    ),
  );
  command(["screenshot", join(out, `${scenario}-forms-blue.png`)]);
  clickGuest("#text");
  command(["press", "Home"]);
  command(["press", "Shift+ArrowRight"]);
  const stateBefore = stylesSchema.parse(guest(styles)).state;
  for (const [mode, accent] of /** @type {[string,string][]} */ ([
    ["light", "green"],
    ["dark", "purple"],
  ])) {
    command(["set", "media", mode]);
    evaluate(
      `import('/sdk/system/appearance.ts').then((m) => (m.setAccent(${JSON.stringify(accent)}), true))`,
    );
    const expected = palette(mode, accent);
    await waitColor(expected.foreground);
    const current = stylesSchema.parse(guest(styles));
    check(
      `${mode} ${accent} accent updates existing controls and frames`,
      current.text.accent === expected.accent &&
        current.check.accent === expected.accent &&
        current.range.accent === expected.accent &&
        current.text.background === expected.input &&
        current.frame === expected.foreground &&
        current.shadow === expected.foreground,
      current,
    );
    check(
      `${mode} ${accent} preserves value, focus, and selection`,
      JSON.stringify(current.state) === JSON.stringify(stateBefore),
      current.state,
    );
    check(
      `${mode} ${accent} preserves page-authored CSS`,
      JSON.stringify(current.authored) === JSON.stringify(initial.authored) &&
        current.authored.color === "rgb(150, 10, 80)" &&
        current.authored.radius === "9px",
      current.authored,
    );
    command(["screenshot", join(out, `${scenario}-forms-${mode}-${accent}.png`)]);
    const pixels = PNG.sync.read(
      readFileSync(join(out, `${scenario}-forms-${mode}-${accent}.png`)),
    ).data;
    check(`${mode} ${accent} keeps the authored input painted`, pinkPixels(pixels) > 1000);
  }
  // A live popup has its own privileged document. Its pixels must change while
  // remaining open, and keyboard commit must still reach the original select.
  const popupPixels = `(()=>{
    for(const c of document.querySelectorAll('body > div > canvas[tabindex="-1"]')) {
      if(!c.clientWidth || !c.clientHeight) continue;
      const p=c.getContext('2d')?.getImageData(0,0,c.width,c.height).data;
      if(!p?.some((v,i)=>i%4===3 && v)) continue;
      let hash=0; for(let i=0;i<p.length;i++) hash=(Math.imul(hash,31)+p[i])|0;
      return {hash,width:c.width,height:c.height};
    }
    return false;
  })()`;
  clickGuest("#choice");
  const popup = popupSchema.parse(await until(popupPixels, 8000));
  const optionPixels = z.number().parse(
    evaluate(`(()=>{
    const c=[...document.querySelectorAll('body > div > canvas[tabindex="-1"]')].find(c=>c.clientWidth && c.clientHeight);
    const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    let pink=0; for(let i=0;i<p.length;i+=4) if(p[i]===255&&p[i+1]===230&&p[i+2]===240) pink++;
    return pink;
  })()`),
  );
  check("native dropdown preserves author-styled option pixels", optionPixels > 100, optionPixels);
  command(["screenshot", join(out, `${scenario}-forms-popup-purple.png`)]);
  evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('green'), true))");
  await waitColor(palette("dark", "green").foreground);
  const changedPopup = await until(
    `(()=>{const p=${popupPixels}; return p && p.hash!==${String(popup.hash)} && p;})()`,
    8000,
  );
  check("changing accent repaints an open dropdown", !!changedPopup, {
    before: popup,
    after: changedPopup,
  });
  command(["screenshot", join(out, `${scenario}-forms-popup-green.png`)]);
  command(["press", "ArrowDown"]);
  command(["press", "Enter"]);
  await until(guestPredicate("document.querySelector('#choice').value === 'Second'"), 8000);
  check("themed dropdown retains native keyboard selection", true);
  clickGuest("#list");
  const selection = z
    .looseObject({ background: z.string(), color: z.string() })
    .parse(
      guest(
        `(()=>{const s=getComputedStyle(document.querySelector('#list option:checked'));return {background:s.backgroundColor,color:s.color};})()`,
      ),
    );
  const expectedSelection = z
    .looseObject({ background: z.string(), text: z.string() })
    .parse(
      evaluate(
        `import('/sdk/platform/vendors/gecko-theme.ts').then(m=>m.geckoTheme('dark','green','').selection)`,
      ),
    );
  /** @param {string} hex */
  const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
  check(
    "focused listbox selection uses the selected accent",
    selection.background === rgb(expectedSelection.background) &&
      selection.color === rgb(expectedSelection.text),
    selection,
  );
  clickGuest("#check");
  check(
    "themed checkbox retains native checked state",
    !guest("document.querySelector('#check').checked"),
  );
  clickGuest('button[type="submit"]');
  check("themed form retains native submission", guest("submissions[0] === 'Keep this value'"));
  command(["set", "media", "light"]);
  evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('blue'), true))");
}
