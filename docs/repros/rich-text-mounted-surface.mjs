// Mounted shared worker + the existing DOM rich surface. Input is deliberately
// sent through the shared port; native browser editing remains disabled here.
export async function probeMountedRichSurface(inputJourney = false) {
  const { RecordingRenderer } = await import("../../sdk/gui/widget-kernel.ts");
  const { RichTextEditor } = await import("../../sdk/gui/internal/widgets/rich-text-editor.ts");
  const { UiEnvironment } = await import("../../sdk/platform/ui-environment.ts");
  const { UiKeyboard } = await import("../../sdk/platform/ui-keyboard.ts");
  const { ManualUiScheduler } = await import("../../sdk/platform/ui-scheduler.ts");
  const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
  const { RichTextSurface } = await import("../../sdk/platform/renderer/dom/rich-text.ts");
  const { wordProcessorPolicy } = await import("../../sdk/platform/renderer/rich-text-policy.ts");
  const renderer = new RecordingRenderer(), keyboard = new UiKeyboard(), scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment({
    geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
    preferences: { read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }), subscribe: () => () => {} },
    keyboard, scheduler, assets: { read: async () => new Uint8Array() }, fonts: { ready: async () => {} }, links: { open: () => {} },
  }, (root, owner, options) => root.mount(renderer, "rich-surface", owner, options), () => { keyboard.dispose(); scheduler.dispose(); });
  const editor = new RichTextEditor("word-processor"), mount = environment.mount(editor);
  const host = document.createElement("div"); document.body.append(host);
  // This bare DOM fixture is not registered in the desktop renderer's widget
  // tree. Isolate it from the desktop's background drag capture during OS input.
  host.addEventListener("pointerdown", event => event.stopPropagation());
  const surface = new RichTextSurface(host, { className: "yore-selectable", contentCss: "", policy: wordProcessorPolicy(() => false), embeds: [{selector:"svg.fancytext",kind:"fancytext"},{selector:"img.clipart",kind:"clipart"}] });
  surface.setHtml("<p>previous</p>");
  surface.attachSharedOwner();
  let release, entered;
  const held = new Promise(resolve => { release = resolve; });
  const preparing = new Promise(resolve => { entered = resolve; });
  let first = true;
  const port = renderer.mounts[0].inputs.attachRichEditing(editor.id, async (value, signal) => {
    const commit = await surface.preparePresentation(value, signal);
    if (first) { first = false; entered(); await held; }
    return commit;
  });
  let interactive = false;
  try {
    const opening = port.open('<p><b>abc</b></p>');
    await preparing;
    const preparedDetached = surface.contentHost().innerHTML === "<p>previous</p>" && surface.contentHost().contentEditable === "false";
    release();
    await opening;
    const echo = surface.readSharedSelection() === null;
    const content = surface.contentHost(), text = content.querySelector("b").firstChild;
    surface.releaseSharedSelectionEcho();
    getSelection().setBaseAndExtent(text, 2, text, 0);
    const observed = surface.readSharedSelection();
    await port.apply({ session: port.session, baseRevision: observed.revision, command: { type: "select-tree", selection: observed.selection } });
    const changed = await port.input({ type: "insert-text", text: "X" });
    const rendered = content.textContent === "Xc" && changed.current.html === '<p><b>Xc</b></p>';
    const selected = changed.state.selection.anchor === 1 && changed.state.selection.focus === 1 && surface.readSharedSelection() === null;
    let mutationsRejected = 0;
    for (const mutate of [() => surface.setHtml("wrong"), () => surface.format("bold"), () => surface.replaceRange({ from: 0, to: 1 }, "wrong"), () => surface.getHtml()]) {
      try { mutate(); } catch (error) { if (String(error).includes("shared owner")) mutationsRejected++; }
    }
    const browserDisabled = content.contentEditable === "false";
    if (inputJourney) {
      const failures = [];
      surface.attachSharedInput(port, error => failures.push(error));
      surface.focus();
      if (inputJourney === "interactive") {
        interactive = true;
        Object.assign(host.style, { position: "fixed", left: "80px", top: "80px", width: "500px", minHeight: "160px", padding: "20px", zIndex: "2147483647", background: "white", color: "black", font: "18px serif" });
        globalThis.richInputProbe = { surface, port, host, failures,
          async dispose() { surface.dispose(); environment.dispose(); await environment.retirement.settled(); host.remove(); delete globalThis.richInputProbe; } };
        return { ready: true };
      }
      const receiver = host.querySelector('textarea[aria-label="Rich text input"]');
      if (inputJourney === "object-layout") {
        const source='<P>a<svg class="fancytext" style="color:red" width="90" height="30"><text y="22">Art</text></svg>b</P>';
        await surface.loadHtml(source);
        const first=surface.embedAt(1);
        const left=await surface.setEmbedLayout(first.id,"left");
        const floated=surface.embedStyle(left,"float") === "left" && surface.embedStyle(left,"margin-right") === "12px";
        const selected=surface.selectedEmbed()?.id === left && left !== first.id;
        const oneStep=surface.history().undo.length === 1;
        const stale=await surface.setEmbedLayout(first.id,"right").then(()=>false,error=>String(error).includes("stale"));
        const inline=await surface.setEmbedLayout(left,"inline");
        const restoredLayout=surface.embedStyle(inline,"float") === "" && surface.embedStyle(inline,"color") === "red";
        await surface.historyAction("undo");await surface.historyAction("undo");
        const undoExact=surface.getHtml() === source;
        editor.setEditable(false);surface.setEditable(false);
        const readOnly=await surface.setEmbedLayout(surface.embedAt(1).id,"right").then(()=>false,error=>String(error).includes("read only"));
        return {floated,selected,oneStep,stale,restoredLayout,undoExact,readOnly,noFailures:failures.length===0};
      }
      if (inputJourney === "replace-object") {
        const source='<P>a<svg class="fancytext"><text>Old</text></svg>b</P>';
        await surface.loadHtml(source);
        const embed=surface.embedAt(1);
        const id=await surface.replaceEmbed(embed.id,'<svg class="fancytext" onclick="bad()"><text>New</text></svg>');
        const replaced=id !== embed.id && content.querySelector("svg text").textContent === "New" && !content.querySelector("[onclick]");
        surface.setEmbedSelected(id);
        const selected=surface.selectedEmbed()?.id === id;
        const oneStep=surface.history().undo.length === 1;
        const stale=await surface.replaceEmbed(embed.id,"bad").then(()=>false,error=>String(error).includes("stale"));
        await surface.historyAction("undo");
        const undoExact=surface.getHtml() === source;
        const fresh=surface.embedAt(1);
        const empty=await surface.replaceEmbed(fresh.id,"<script>bad()</script>") === null && surface.getHtml() === source;
        editor.setEditable(false);surface.setEditable(false);
        const readOnly=await surface.replaceEmbed(fresh.id,"bad").then(()=>false,error=>String(error).includes("read only"));
        return {replaced,selected,oneStep,stale,undoExact,empty,readOnly,noFailures:failures.length===0};
      }
      if (inputJourney === "remove-object") {
        const source='<P>a<svg class="fancytext"><text>Art</text></svg>b</P>';
        await surface.loadHtml(source);
        const embed=surface.embedAt(1);
        surface.setEmbedSelected(embed.id);
        const receipt=await surface.removeEmbed(embed.id);
        const removed=receipt === "<p>ab</p>" && !content.querySelector("svg");
        const oneStep=surface.history().undo.length === 1;
        const stale=await surface.removeEmbed(embed.id).then(()=>false,error=>String(error).includes("stale"));
        await surface.historyAction("undo");
        const undoExact=surface.getHtml() === source;
        const fresh=surface.embedAt(1);
        const reminted=fresh.id !== embed.id;
        const pending=port.input({type:"insert-text",text:"X"});
        const late=surface.removeEmbed(fresh.id).then(()=>false,error=>String(error).includes("stale base revision"));
        await pending;
        const rejected=await late;
        const preserved=!!content.querySelector("svg");
        return {removed,oneStep,stale,undoExact,reminted,rejected,preserved,noFailures:failures.length===0};
      }
      if (inputJourney === "inline") {
        const source="<P>ab</P>";
        await surface.loadHtml(source);
        const receipt=await surface.insertInline('<svg class="fancytext" width="90" height="30" onclick="bad()"><text y="22">Art</text></svg>',{from:1,to:1});
        const svg=content.querySelector("svg");
        const admitted=receipt === surface.getHtml() && svg?.namespaceURI === "http://www.w3.org/2000/svg" && !svg.hasAttribute("onclick");
        const oneStep=surface.history().undo.length === 1;
        await port.input({type:"insert-text",text:"X"});
        const afterObject=surface.getHtml().includes('</svg>\u200bXb</p>');
        await surface.historyAction("undo"); await surface.historyAction("undo");
        const undoExact=surface.getHtml() === source;
        const empty=await surface.insertInline("<script>bad()</script>",{from:0,to:2}) === source;
        editor.setEditable(false);surface.setEditable(false);
        const rejected=await surface.insertInline("x").then(()=>false,error=>String(error).includes("read only"));
        return {admitted,oneStep,afterObject,undoExact,empty,rejected,noFailures:failures.length === 0};
      }
      if (inputJourney === "history") {
        const {pageEditorHistory} = await import("/apps/page/editor-history.ts");
        const source = "<P>original</P>";
        await surface.loadHtml(source);
        const notifications=[];
        const unsubscribe=surface.onInput(sample=>notifications.push(sample.inputType));
        const history=pageEditorHistory(surface,()=>true,error=>failures.push(error));
        await port.input({type:"insert-text",text:"a"});
        await port.input({type:"insert-text",text:"b"});
        const steps=history.timeline().steps;
        const ids=steps.map(step=>step.id);
        history.jumpTo(0);
        await port.flush(); await Promise.resolve();
        const undoExact=surface.getHtml() === source;
        const redoOrder=history.timeline().steps.map(step=>step.id).join() === ids.join();
        history.jumpTo(2);
        await port.flush(); await Promise.resolve();
        const restored=surface.getHtml() === "<p>aboriginal</p>";
        const notified=notifications.join() === "historyUndo,historyUndo,historyRedo,historyRedo";
        const timeline=history.timeline().position === 2 && history.canUndo() && !history.canRedo();
        unsubscribe();
        return {undoExact,redoOrder,restored,notified,timeline,noFailures:failures.length === 0};
      }
      if (inputJourney === "receive") {
        const source = "<P><b>abc</b></P>";
        await surface.loadHtml(source);
        const equivalent = await surface.receiveHtml("<p><b>abc</b></p>") === source;
        const receipt = await surface.receiveHtml("<P>remote</P>");
        const changed = receipt === "<P>remote</P>" && content.textContent === "remote";
        const typing = port.input({type:"insert-text",text:"local "});
        const stale = surface.receiveHtml("wrong").then(()=>false,error=>String(error).includes("stale base revision"));
        await typing;
        const rejected = await stale;
        const preserved = content.textContent === "local remote";
        editor.setEditable(false);surface.setEditable(false);
        const readOnly = await surface.receiveHtml("<p>peer</p>") === "<p>peer</p>";
        return {equivalent,changed,rejected,preserved,readOnly,noFailures:failures.length === 0};
      }
      if (inputJourney === "clipboard") {
        const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
        const writes = [];
        let failure;
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
          async write(items) {
            if (failure) throw failure;
            const item = items[0];
            const text = await (await item.getType("text/plain")).text();
            const html = await (await item.getType("text/html")).text();
            writes.push({ text, html });
          },
        } });
        try {
          const source = "<P><b>abc</b></P>";
          await surface.loadHtml(source);
          surface.select({from:0,to:2});
          const event = new ClipboardEvent("copy", { bubbles:true, cancelable:true });
          receiver.dispatchEvent(event);
          await surface.flushSharedInput();
          const copied = writes.length === 1 && writes[0].text === "ab" && writes[0].html.includes("<b>ab</b>");
          const untouched = surface.getHtml() === source;
          surface.format("cut");
          await surface.flushSharedInput();
          const cut = content.textContent === "c" && writes.length === 2;
          await port.input({type:"undo"});
          const undoExact = surface.getHtml() === source;
          surface.select({from:0,to:0});
          await surface.flushSharedInput();
          surface.format("cut");
          await surface.flushSharedInput();
          const emptyCut = writes.length === 2 && surface.getHtml() === source;
          await surface.loadHtml("<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></tbody></table>");
          surface.select({from:0,to:surface.length()});
          await surface.flushSharedInput();
          surface.format("copy");
          await surface.flushSharedInput();
          const tableText = writes.at(-1).text === "a\tb\nc\td";
          await surface.loadHtml(source);
          surface.select({from:0,to:2});
          await surface.flushSharedInput();
          failure = { kind: "clipboard refused" };
          surface.format("cut");
          const rejected = await surface.flushSharedInput().then(()=>false,error=>error === failure);
          return { copied, untouched, cut, undoExact, emptyCut, tableText, rejected,
            prevented:event.defaultPrevented, unchanged:surface.getHtml() === source,
            exactFailure:failures.length === 1 && failures[0] === failure };
        } finally {
          if (descriptor) Object.defineProperty(navigator, "clipboard", descriptor);
          else delete navigator.clipboard;
        }
      }
      if (inputJourney === "menu-paste") {
        const source="<P><b>abc</b></P>";
        await surface.loadHtml(source);
        const receipt=await surface.pasteText("one\r\ntwo",{from:1,to:2});
        const inserted=receipt === "<p><b>aone<br>twoc</b></p>" && content.querySelectorAll("br").length === 1;
        await port.input({type:"undo"});
        const undoExact=surface.getHtml() === source;
        const empty=await surface.pasteText("",{from:1,to:2}) === source;
        editor.setEditable(false);surface.setEditable(false);
        const rejected=await surface.pasteText("wrong",{from:1,to:2}).then(()=>false,error=>String(error).includes("read only"));
        return {inserted,undoExact,empty,rejected,unchanged:surface.getHtml() === source,noFailures:failures.length === 0};
      }
      if (inputJourney === "links") {
        const source="<P><b>abc</b></P>";
        await surface.loadHtml(source);
        const createdReceipt=await surface.setLink({from:0,to:3},{href:"https://example.com"});
        const created=content.querySelector("a")?.getAttribute("href") === "https://example.com" && createdReceipt === surface.getHtml();
        await surface.setLink({from:0,to:3},{href:"https://example.org",text:"site"});
        const updated=content.querySelector("a")?.textContent === "site" && content.querySelector("a").getAttribute("href") === "https://example.org";
        await surface.setLink({from:0,to:4},{href:null});
        const removed=!content.querySelector("a") && content.textContent === "site";
        await port.input({type:"undo"}); await port.input({type:"undo"}); await port.input({type:"undo"});
        const undoExact=surface.getHtml() === source;
        editor.setEditable(false);surface.setEditable(false);
        const rejected=await surface.setLink({from:0,to:3},{href:"https://example.com"}).then(()=>false,error=>String(error).includes("read only"));
        return {created,updated,removed,undoExact,rejected,unchanged:surface.getHtml() === source,noFailures:failures.length === 0};
      }
      if (inputJourney === "highlights") {
        await surface.loadHtml("<p><b>cat</b> cat</p>");
        const before = await port.flush(), html = content.innerHTML;
        const text = content.querySelector("b").firstChild;
        const initialNames = new Set(CSS.highlights.keys());
        surface.setHighlights([{from:0,to:3},{from:4,to:7}],0);
        const names = [...CSS.highlights.keys()].filter(name => !initialNames.has(name));
        const painted = names.length === 2 && CSS.highlights.get(names.find(name => !name.endsWith("-active"))).size === 2;
        const untouched = content.innerHTML === html && content.querySelector("b").firstChild === text && (await port.flush()).state.revision === before.state.revision;
        surface.revealHighlight(1); await surface.flushSharedInput();
        const selection = surface.selection();
        const selected = selection.from === 4 && selection.to === 7;
        const retained = names.every(name => CSS.highlights.has(name));
        const source = await surface.checkpointHtml() === before.current.source;
        const receipt = await surface.replaceRanges([{from:0,to:3},{from:4,to:7}],"dog");
        const invalidated = names.every(name => !CSS.highlights.has(name)) && receipt === "<p><b>dog</b> dog</p>";
        surface.setHighlights([{from:0,to:3}],0);
        surface.clearHighlights();
        const cleared = [...CSS.highlights.keys()].every(name => initialNames.has(name));
        surface.setHighlights([{from:0,to:3}],0);
        surface.dispose();
        const retired = [...CSS.highlights.keys()].every(name => initialNames.has(name));
        return {painted,untouched,selected,retained,source,invalidated,cleared,retired,noFailures:failures.length === 0};
      }
      if (inputJourney === "replace-all") {
        const source = "<P><b>cat</b> cat cat</P>";
        await surface.loadHtml(source);
        const before = await port.flush();
        const receipt = await surface.replaceRanges([{from:0,to:3},{from:4,to:7},{from:8,to:11}],"elephant");
        const result = await port.flush();
        const rendered = content.textContent === "elephant elephant elephant" && content.querySelector("b").textContent === "elephant";
        const oneUndo = result.undo.length === 1;
        await port.input({type:"undo"});
        const exactUndo = await surface.checkpointHtml() === source;
        await port.input({type:"redo"});
        const redo = content.textContent === "elephant elephant elephant";
        const current = await port.flush();
        const rejected = await port.apply({session:port.session,baseRevision:current.state.revision,command:{type:"replace-ranges",ranges:[{from:0,to:8},{from:2,to:6}],text:"wrong"}}).then(()=>false,error=>String(error).includes("overlap"));
        const recovered = await port.apply({session:port.session,baseRevision:current.state.revision,command:{type:"read"}});
        return {receipt:receipt === result.current.source,rendered,oneUndo,exactUndo,redo,rejected,unchanged:recovered.current.source === current.current.source,noFailures:failures.length === 0};
      }
      if (inputJourney === "toolbar") {
        const notifications=[];
        surface.onInput(sample=>notifications.push({type:sample.inputType,source:surface.getHtml()}));
        const source = "<p>abc</p>";
        await surface.loadHtml(source);
        surface.select({from:0,to:3}); await surface.flushSharedInput();
        surface.format("bold");
        const saved = surface.checkpointHtml();
        const bold = await saved === "<p><b>abc</b></p>";
        await surface.flushSharedInput();
        const active = surface.formatState(["bold"]).active.has("bold");
        surface.format("undo"); await surface.flushSharedInput();
        const undone = surface.getHtml() === source;
        surface.format("redo"); await surface.flushSharedInput();
        const redone = surface.getHtml() === "<p><b>abc</b></p>";
        surface.textColor({rgb:[12,34,56],opacity:1}); await surface.flushSharedInput();
        const color = (await surface.checkpointHtml()).includes("data-yore-text-color");
        surface.select({from:3,to:3}); await surface.flushSharedInput();
        surface.format("italic"); surface.insertText("X"); await surface.flushSharedInput();
        const italic = Array.from(content.querySelectorAll("span")).find(element => element.textContent === "X");
        const typed = content.textContent === "abcX" && !!italic && getComputedStyle(italic).fontStyle === "italic";
        editor.setEditable(false); surface.setEditable(false);
        const before = surface.getHtml();
        surface.format("bold");
        const rejected = await surface.flushSharedInput().then(()=>false,error=>String(error).includes("read only"));
        const notified = notifications.map(value=>value.type).join() === "formatBold,historyUndo,historyRedo,formatFontColor,formatItalic,insertText";
        const presentedBeforeNotify = notifications[0].source === "<p><b>abc</b></p>" && notifications[1].source === source && notifications.at(-1).source === before;
        return {bold,active,undone,redone,color,typed,rejected,notified,presentedBeforeNotify,unchanged:surface.getHtml() === before,oneFailure:failures.length === 1};
      }
      if (inputJourney === "reads") {
        const source = "<P style='text-align:center'><B>abc</B></P>";
        await surface.loadHtml(source);
        const value = await port.flush();
        await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"select-tree",selection:{anchor:{path:[0,0,0],offset:3},focus:{path:[0,0,0],offset:0}}}});
        const selection = surface.selection();
        const backward = selection.from === 0 && selection.to === 3 && selection.direction === "backward";
        const reference = document.createElement("div"); reference.contentEditable="true"; reference.textContent="unrelated"; document.body.append(reference);
        let independent;
        try {
          reference.focus(); getSelection().selectAllChildren(reference);
          const format = surface.formatState(["bold","italic","justifyCenter"]);
          independent = format.active.has("bold") && !format.active.has("italic") && format.active.has("justifyCenter") && format.block === "P";
        } finally { reference.remove(); }
        const pending = port.input({type:"insert-text",text:"X"});
        const lastPresented = surface.getHtml() === source;
        await pending;
        const updated = surface.getHtml() === (await port.flush()).current.source && surface.getText() === (await port.flush()).state.text && surface.length() === surface.getText().length;
        const committedSource = surface.getHtml();
        await port.input({type:"preedit",text:"仮",start:1,length:0});
        const committedRead = surface.getHtml() === committedSource && surface.getText().includes("仮");
        await port.input({type:"cancel-composition"});
        surface.dispose();
        let retired=false; try {surface.getHtml();} catch(error) {retired=String(error).includes("retired");}
        return {backward,independent,lastPresented,updated,committedRead,retired,noFailures:failures.length === 0};
      }
      if (inputJourney === "load") {
        const before = port.input({type:"insert-text",text:"discarded"});
        const source = "<P data-authored='yes' ><B></B></P>";
        const loading = surface.loadHtml(source);
        const after = port.input({type:"insert-text",text:"N"});
        await before;
        const exact = await loading === source;
        const typed = (await after).current.html === '<p data-authored="yes"><b>N</b></p>';
        await port.input({type:"undo"});
        const undoBaseline = await surface.checkpointHtml() === source;
        await port.input({type:"undo"});
        const noOldHistory = await surface.checkpointHtml() === source;
        editor.setEditable(false); surface.setEditable(false);
        const readonlyLoad = await surface.loadHtml("<P>readonly</P>") === "<P>readonly</P>" && content.textContent === "readonly";
        editor.setEditable(true); surface.setEditable(true);
        await port.input({type:"preedit",text:"仮",start:1,length:0});
        const rejected = await surface.loadHtml("wrong").then(() => false,error => String(error).includes("composition must finish"));
        await port.input({type:"cancel-composition"});
        const preserved = await surface.checkpointHtml() === "<P>readonly</P>";
        return {exact,typed,undoBaseline,noOldHistory,readonlyLoad,rejected,preserved,noFailures:failures.length === 0};
      }
      if (inputJourney === "standalone" || inputJourney === "standalone-failure") {
        host.style.setProperty("--c-accent", "12 34 56");
        host.style.colorScheme = "dark";
        const source = `<p><span data-yore-text-color='{"token":"accent","opacity":1}'>Theme</span><span style="color:light-dark(red,blue)">Pair</span></p>`;
        let value = await port.flush();
        value = await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"receive-document",source}});
        const expected = Array.from(content.querySelectorAll("span"), e => getComputedStyle(e).color);
        const domBefore = content.innerHTML, children = host.childNodes.length;
        if (inputJourney === "standalone-failure") {
          const failure = new Error("export color resolution failed");
          const original = window.getComputedStyle;
          window.getComputedStyle = function(element, ...args) {
            if (element.closest('[aria-hidden="true"]')) throw failure;
            return original.call(this,element,...args);
          };
          let caught;
          try { caught = await surface.checkpointHtml(true).catch(error => error); }
          finally { window.getComputedStyle = original; }
          return {exact:caught === failure,cleaned:host.childNodes.length === children,unchanged:content.innerHTML === domBefore && await surface.checkpointHtml() === source};
        }
        const exported = surface.checkpointHtml(true);
        const later = port.input({type:"insert-text",text:"Later"});
        const html = await exported;
        const parsed = new DOMParser().parseFromString(html,"text/html");
        const spans = Array.from(parsed.querySelectorAll("span"));
        const captured = parsed.body.textContent === "ThemePair";
        const colors = spans.every((element,index) => element.style.color === expected[index]);
        const portable = !html.includes("data-yore-text-color") && !html.includes("var(") && !html.includes("light-dark(");
        await later;
        const current = await port.flush();
        const laterRetained = current.current.source.includes("Later");
        await port.input({type:"undo"});
        const sourceUnchanged = await surface.checkpointHtml() === source && content.innerHTML === domBefore;
        await port.input({type:"preedit",text:"仮",start:1,length:0});
        const provisional = content.textContent.includes("仮");
        const committed = !(await surface.checkpointHtml(true)).includes("仮");
        await port.input({type:"cancel-composition"});
        return {captured,colors,portable,laterRetained,sourceUnchanged,provisional,committed,cleaned:host.childNodes.length === children,noFailures:failures.length === 0};
      }
      if (inputJourney === "checkpoint") {
        let value = await port.flush();
        const original = "<p data-note='authored' >abc</p>";
        value = await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"receive-document",source:original}});
        const exact = await surface.checkpointHtml() === original;
        await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"select-tree",selection:{anchor:{path:[0,0],offset:1},focus:{path:[0,0],offset:1}}}});
        const firstEdit = port.input({type:"insert-text",text:"X"});
        const first = surface.checkpointHtml();
        const firstTree = surface.checkpointTree();
        const secondEdit = port.input({type:"insert-text",text:"Y"});
        const second = surface.checkpointHtml();
        const [a,b] = await Promise.all([firstEdit,secondEdit]);
        const ordered = await first === a.current.source && await second === b.current.source && a.current.source !== b.current.source;
        await port.input({type:"preedit",text:"仮",start:1,length:0});
        const textOf = node => node.nodeType === 3 ? (node.data ?? "") : node.childNodes.map(textOf).join("");
        const structuredOrdered = textOf(await firstTree) === "aXbc";
        const provisionalVisible = content.textContent.includes("仮");
        const preeditTree = await surface.checkpointTree();
        const structuredCommitted = textOf(preeditTree) === "aXYbc" && content.textContent.includes("仮");
        const excludesPreedit = await surface.checkpointHtml() === b.current.source;
        await port.input({type:"cancel-composition"});
        const cancelled = await surface.checkpointHtml() === b.current.source;
        await port.input({type:"undo"}); await port.input({type:"undo"});
        const undoExact = await surface.checkpointHtml() === original;
        surface.dispose();
        const retired = await surface.checkpointHtml().then(() => false,error => String(error).includes("retired"));
        return {exact,ordered,structuredOrdered,structuredCommitted,provisionalVisible,excludesPreedit,cancelled,undoExact,retired};
      }
      if (inputJourney === "notifications") {
        const samples = [];
        const off = surface.onInput(sample => samples.push({ ...sample, text: content.textContent }));
        const before = (inputType, data = null) => receiver.dispatchEvent(new InputEvent("beforeinput", {inputType,data,bubbles:true,cancelable:true}));
        const compose = (phase,data) => receiver.dispatchEvent(new CompositionEvent(`composition${phase}`, {data,bubbles:true}));
        before("insertText", "Y");
        const deferred = samples.length === 0;
        await surface.flushSharedInput();
        const typed = samples.length === 1 && samples[0].inputType === "insertText" && samples[0].data === "Y" && samples[0].text === "XYc";
        compose("start", ""); compose("update", "仮"); await surface.flushSharedInput();
        const provisional = samples.length === 1;
        compose("end", "字"); before("insertText", "字"); await surface.flushSharedInput();
        const committed = samples.length === 2 && samples[1].inputType === "insertFromComposition" && samples[1].text === "XY字c" && !samples[1].composing;
        compose("start", ""); compose("update", "消"); compose("end", ""); await surface.flushSharedInput();
        const cancelled = samples.length === 2;
        before("historyUndo"); await surface.flushSharedInput();
        const undo = samples.length === 3 && samples[2].inputType === "historyUndo" && samples[2].text === "XYc";
        off(); before("insertText", "Z"); await surface.flushSharedInput();
        const unsubscribed = samples.length === 3;
        surface.onInput(sample => samples.push(sample));
        editor.setEditable(false);
        before("insertText", "blocked");
        const rejected = await surface.flushSharedInput().then(() => false, error => String(error).includes("read only"));
        return {deferred,typed,provisional,committed,cancelled,undo,unsubscribed,rejected, rejectedNotNotified:samples.length === 3, exactFailure:failures.length === 1 && String(failures[0]).includes("read only")};
      }
      if (inputJourney === "paste-failure") {
        const failure = new Error("paste policy rejected");
        const before = await port.flush();
        surface.onPaste(() => { throw failure; });
        const data = new DataTransfer(); data.setData("text/plain", "wrong");
        const event = new ClipboardEvent("paste", {clipboardData:data,bubbles:true,cancelable:true});
        receiver.dispatchEvent(event);
        const caught = await surface.flushSharedInput().then(() => null, error => error);
        const after = await port.flush();
        return { prevented:event.defaultPrevented, exact: caught === failure && failures.length === 1 && failures[0] === failure, unchanged:before.state.revision === after.state.revision && before.current.source === after.current.source };
      }
      if (inputJourney === "paste") {
        const select = async () => {
          let value = await port.flush();
          value = await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"receive-document",source:"<p>abc</p>"}});
          return await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"select-tree",selection:{anchor:{path:[0,0],offset:1},focus:{path:[0,0],offset:2}}}});
        };
        const paste = (text, html = "") => {
          const data = new DataTransfer(); data.setData("text/plain",text); if (html) data.setData("text/html",html);
          const event = new ClipboardEvent("paste", {clipboardData:data,bubbles:true,cancelable:true});
          receiver.dispatchEvent(event);
          data.setData("text/plain", "late clipboard mutation");
          data.setData("text/html", "<i>late clipboard mutation</i>");
          return event.defaultPrevented;
        };
        await select();
        let sample;
        let disposePolicy = surface.onPaste(value => { sample = value; return "cancel"; });
        const beforeCancel = await port.flush();
        paste("cancel text", "<b>cancel html</b>");
        await surface.flushSharedInput();
        const cancelled = (await port.flush()).state.revision === beforeCancel.state.revision;
        const capturedPolicy = sample.text === "cancel text" && sample.html === "<b>cancel html</b>" && !sample.shift;
        disposePolicy();
        disposePolicy = surface.onPaste(() => ({ insertText: "policy\r\ntext" }));
        paste("wrong", "<b>wrong</b>"); await surface.flushSharedInput();
        const policyText = (await port.flush()).current.html === "<p>apolicy<br>textc</p>";
        disposePolicy(); await select();
        disposePolicy = surface.onPaste(() => ({ insertHtml: "<i>policy</i><script>wrong</script>" }));
        paste("wrong"); await surface.flushSharedInput();
        const policyHtml = (await port.flush()).current.html === "<p>a<i>policy</i>c</p>";
        disposePolicy(); await select();
        const prevented = paste("plain", "<b>Rich</b><script>bad</script>");
        await surface.flushSharedInput();
        let value = await port.flush();
        const rich = value.current.html === "<p>a<b>Rich</b>c</p>";
        const undo = (await port.input({type:"undo"})).current.source === "<p>abc</p>";
        await select();
        receiver.dispatchEvent(new KeyboardEvent("keydown",{key:"v",metaKey:true,shiftKey:true,bubbles:true}));
        paste("one\r\ntwo", "<b>wrong</b>");
        receiver.dispatchEvent(new KeyboardEvent("keyup",{key:"Shift",shiftKey:false,bubbles:true}));
        await surface.flushSharedInput();
        const plain = (await port.flush()).current.html === "<p>aone<br>twoc</p>";
        await select();
        value = await port.flush(); paste(""); await surface.flushSharedInput();
        const empty = (await port.flush()).state.revision === value.state.revision;
        paste("P");
        receiver.dispatchEvent(new InputEvent("beforeinput",{inputType:"insertText",data:"T",bubbles:true,cancelable:true}));
        await surface.flushSharedInput();
        const ordered = (await port.flush()).current.html === "<p>aPTc</p>";
        await select();
        editor.setEditable(false); surface.setEditable(false);
        paste("blocked"); await surface.flushSharedInput();
        const readOnly = (await port.flush()).current.source === "<p>abc</p>";
        return {cancelled,capturedPolicy,policyText,policyHtml,prevented,rich,undo,plain,empty,ordered,readOnly,noFailures:failures.length === 0};
      }
      if (inputJourney === "scroll") {
        Object.assign(host.style, { position: "fixed", left: "80px", top: "80px", width: "500px", minHeight: "160px", padding: "20px", zIndex: "2147483647", background: "white", color: "black", font: "18px serif" });
        Object.assign(content.style, { height: "80px", overflow: "auto" });
        let value = await port.flush();
        value = await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "receive-document", source: Array.from({length:20}, (_,index) => `<p>line ${index}</p>`).join("") } });
        value = await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "select-tree", selection: { anchor: {path:[19,0],offset:7}, focus: {path:[19,0],offset:7} } } });
        const hidden = () => getComputedStyle(receiver).caretColor === "rgba(0, 0, 0, 0)";
        const clipped = hidden() && content.scrollTop === 0;
        const within = receiver.getBoundingClientRect().bottom <= content.getBoundingClientRect().bottom;
        receiver.dispatchEvent(new InputEvent("beforeinput", {inputType:"insertText",data:"X",bubbles:true,cancelable:true}));
        await surface.flushSharedInput();
        value = await port.flush();
        const typedRevealed = !hidden() && content.scrollTop > 0 && value.current.html.endsWith("<p>line 19X</p>");
        const revision = value.state.revision;
        content.scrollTop = 0; content.dispatchEvent(new Event("scroll"));
        const manualPreserved = content.scrollTop === 0 && hidden() && (await port.flush()).state.revision === revision;
        receiver.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowLeft",bubbles:true,cancelable:true}));
        await surface.flushSharedInput();
        const navigationRevealed = content.scrollTop > 0 && !hidden();
        value = await port.flush();
        await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"select-tree",selection:{anchor:{path:[10,0],offset:3},focus:{path:[10,0],offset:3}}}});
        const selection = getSelection(), range = document.createRange(); range.setStart(selection.focusNode, selection.focusOffset); range.collapse(true);
        const naturalTop = range.getBoundingClientRect().top - content.getBoundingClientRect().top + content.scrollTop;
        content.scrollTop = naturalTop + 5; content.dispatchEvent(new Event("scroll"));
        const partialClip = !hidden() && Math.abs(parseFloat(receiver.style.clipPath.slice(6)) - 5) < 0.1;
        receiver.blur(); content.scrollTop = 0; content.dispatchEvent(new Event("scroll"));
        value = await port.flush();
        await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"receive-document",source:value.current.html+"<p>remote tail</p>"}});
        const remotePreserved = content.scrollTop === 0;
        Object.assign(content.style, {width:"120px",whiteSpace:"pre"});
        value = await port.flush();
        value = await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"receive-document",source:`<p>${"abcdefghij".repeat(10)}</p>`}});
        await port.apply({session:port.session,baseRevision:value.state.revision,command:{type:"select-tree",selection:{anchor:{path:[0,0],offset:100},focus:{path:[0,0],offset:100}}}});
        surface.focus();
        const horizontalRevealed = content.scrollLeft > 0 && !hidden();
        content.scrollLeft=0; content.dispatchEvent(new Event("scroll"));
        const horizontalClipped = hidden();
        content.style.fontSize="120px";
        receiver.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}));
        await surface.flushSharedInput();
        const tallTop = content.scrollTop;
        content.dispatchEvent(new Event("scroll"));
        const tallStable = content.scrollTop === tallTop && !hidden();
        const containedOverflow = host.scrollHeight === host.clientHeight && host.scrollWidth === host.clientWidth;
        return { clipped, within, typedRevealed, manualPreserved, navigationRevealed, partialClip, remotePreserved, horizontalRevealed, horizontalClipped, tallStable, containedOverflow, noFailures: failures.length === 0 };
      }
      if (inputJourney === "measurement-failure") {
        const value = await port.flush(), failure = new Error("injected glyph measurement failure");
        const original = Range.prototype.getBoundingClientRect;
        let observed;
        Range.prototype.getBoundingClientRect = function() {
          if (this.startContainer.nodeType === 3 && this.startContainer.data === "\u200b" && content.contains(this.startContainer)) throw failure;
          return original.call(this);
        };
        try {
          observed = await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "receive-document", source: "<p><b></b></p>" } }).catch(error => error);
        } finally { Range.prototype.getBoundingClientRect = original; }
        return { exactFailure: observed === failure, restoredDom: content.innerHTML === "<p><b></b></p>", noProbe: content.querySelector("b").childNodes.length === 0, latchedFailure: await port.flush().catch(error => error) === failure };
      }
      if (inputJourney === "empty") {
        const checks = [];
        for (const [source, expected] of [["", "X"], ["<P></P>", "<p>X</p>"], ["<p><b></b></p>", "<p><b>X</b></p>"], ["<p></p><p>next</p>", "<p>X</p><p>next</p>"]]) {
          const before = await port.flush();
          const received = await port.apply({ session: port.session, baseRevision: before.state.revision, command: { type: "receive-document", source } });
          const nodes = [content, ...content.querySelectorAll("*")].map(node => ({ node, children: [...node.childNodes] }));
          const html = content.innerHTML;
          content.dispatchEvent(new Event("scroll"));
          const exactDom = html === content.innerHTML && nodes.every(({node, children}) => children.length === node.childNodes.length && children.every((child, index) => node.childNodes[index] === child));
          const painted = receiver.getBoundingClientRect().height > 0 && getComputedStyle(receiver).caretColor !== "rgba(0, 0, 0, 0)";
          const noSelectionEcho = surface.readSharedSelection() === null;
          receiver.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", bubbles: true, cancelable: true }));
          await surface.flushSharedInput();
          const typed = await port.flush();
          receiver.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true }));
          await surface.flushSharedInput();
          const undone = await port.flush();
          checks.push({ source, untouched: received.current.source === source, typed: typed.current.html === expected, undo: undone.current.source === source, exactDom, painted, noSelectionEcho });
        }
        return { checks, allMatch: checks.every(c => c.untouched && c.typed && c.undo && c.exactDom && c.painted && c.noSelectionEcho), noFailures: failures.length === 0 };
      }
      if (inputJourney === "geometry") {
        Object.assign(host.style, { position: "fixed", left: "80px", top: "80px", width: "500px", minHeight: "160px", padding: "20px", zIndex: "2147483647", background: "white", color: "black", font: "18px serif", transformOrigin: "top left" });
        const geometry = [];
        for (const [index, transform] of ["none", "scale(1.5)", "rotate(15deg) scale(1.5)"].entries()) {
          host.style.transform = transform;
          receiver.dispatchEvent(new KeyboardEvent("keydown", { key: index % 2 ? "ArrowLeft" : "ArrowRight", bubbles: true, cancelable: true }));
          await surface.flushSharedInput();
          const snapshot = await port.flush(), range = document.createRange();
          const point = snapshot.selection.focus;
          const node = point.path.reduce((parent, index) => parent.childNodes[index], content);
          range.setStart(node, point.offset); range.collapse(true);
          const expected = range.getBoundingClientRect();
          const line = document.createElement("span");
          Object.assign(line.style, { position: "absolute", left: receiver.style.left, top: receiver.style.top, width: "0", height: receiver.style.height });
          receiver.parentElement.append(line);
          try {
            const actual = line.getBoundingClientRect();
            geometry.push({ transform, same: Math.abs(actual.left - expected.left) < 0.1 && Math.abs(actual.top - expected.top) < 0.1 && Math.abs(actual.height - expected.height) < 0.1 });
          } finally { line.remove(); }
        }
        // A late pointer receipt must reject rather than retarget the new tree.
        const glyph = document.createRange();
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
        let firstText;
        do { firstText = walker.nextNode(); } while (firstText && !firstText.length);
        if (!firstText) throw new Error("Missing pointer fixture text");
        glyph.setStart(firstText, 0); glyph.setEnd(firstText, 1);
        const rect = glyph.getBoundingClientRect();
        const pointerSample = { pointerId: 17, button: 0, bubbles: true, clientX: (rect.left + rect.right) / 2, clientY: (rect.top + rect.bottom) / 2 };
        content.dispatchEvent(new PointerEvent("pointerdown", pointerSample));
        const updated = await port.input({ type: "insert-text", text: "Z" });
        document.dispatchEvent(new PointerEvent("pointerup", pointerSample));
        const stale = await surface.flushSharedInput().then(() => false, error => String(error).includes("changed during pointer gesture"));
        const after = await port.flush();
        return { geometry, allMatch: geometry.every(value => value.same), stale, unchangedByStalePointer: after.state.revision === updated.state.revision && after.current.source === updated.current.source, exactReportedFailure: failures.length === 1 && String(failures[0]).includes("changed during pointer gesture") };
      }
      if (inputJourney === "navigation") {
        const cases = [
          { text: "abcd", at: 2, right: false, extend: false },
          { text: "abcd", at: 1, right: true, extend: true },
          { text: "a👩🏽‍💻b", at: 1, right: true, extend: false },
          { text: "a👩🏽‍💻b", at: 8, right: false, extend: true },
          { text: "abc אבג def", at: 5, right: true, extend: false },
          { text: "abc אבג def", at: 5, right: false, extend: true },
        ];
        const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
        cases.push(
          { text: "one two three", at: 5, key: "ArrowLeft", modifiers: mac ? { altKey: true } : { ctrlKey: true }, direction: "left", granularity: "word", extend: false },
          { text: "one two three", at: 5, key: "ArrowRight", modifiers: mac ? { altKey: true } : { ctrlKey: true }, direction: "right", granularity: "word", extend: true },
          { text: "one two three", at: 5, key: "Home", direction: "backward", granularity: mac ? "documentboundary" : "lineboundary", extend: true },
          { text: "one two three", at: 5, key: "End", direction: "forward", granularity: mac ? "documentboundary" : "lineboundary", extend: false },
        );
        if (mac) cases.push(
          { text: "one two three", at: 5, key: "a", modifiers: { ctrlKey: true }, direction: "backward", granularity: "lineboundary", extend: false },
          { text: "one two three", at: 5, key: "e", modifiers: { ctrlKey: true }, direction: "forward", granularity: "lineboundary", extend: true },
          { text: "one two three", at: 5, key: "ArrowLeft", modifiers: { metaKey: true }, direction: "left", granularity: "lineboundary", extend: false },
          { text: "one two three", at: 5, key: "ArrowRight", modifiers: { metaKey: true }, direction: "right", granularity: "lineboundary", extend: true },
        );
        const comparisons = [];
        for (const c of cases) {
          let value = await port.flush();
          value = await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "receive-document", source: `<p>${c.text}</p>` } });
          await port.apply({ session: port.session, baseRevision: value.state.revision, command: { type: "select-tree", selection: { anchor: { path: [0,0], offset: c.at }, focus: { path: [0,0], offset: c.at } } } });
          const reference = document.createElement("div"); reference.contentEditable = "true"; reference.className = "yore-selectable"; reference.innerHTML = `<p>${c.text}</p>`; document.body.append(reference);
          let expected;
          try {
            reference.focus(); const text = reference.firstChild.firstChild;
            getSelection().setBaseAndExtent(text, c.at, text, c.at);
            getSelection().modify(c.extend ? "extend" : "move", c.direction ?? (c.right ? "right" : "left"), c.granularity ?? "character");
            const offset = (node, at) => { const range = document.createRange(); range.selectNodeContents(reference); range.setEnd(node, at); return range.toString().length; };
            expected = { anchor: offset(getSelection().anchorNode, getSelection().anchorOffset), focus: offset(getSelection().focusNode, getSelection().focusOffset) };
          } finally { reference.remove(); }
          surface.focus();
          receiver.dispatchEvent(new KeyboardEvent("keydown", { key: c.key ?? (c.right ? "ArrowRight" : "ArrowLeft"), ...c.modifiers, shiftKey: c.extend, bubbles: true, cancelable: true }));
          await surface.flushSharedInput();
          const actual = (await port.flush()).state.selection;
          comparisons.push({ expected, actual, same: actual.anchor === expected.anchor && actual.focus === expected.focus });
        }
        return { comparisons, allMatch: comparisons.every(c => c.same), noFailures: failures.length === 0 };
      }
      const before = (inputType, data = null) => receiver.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }));
      const composition = (phase, data) => receiver.dispatchEvent(new CompositionEvent(`composition${phase}`, { data, bubbles: true }));
      const prevented = !before("insertText", "Y");
      await surface.flushSharedInput();
      const typed = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("update", "仮"); composition("end", "字");
      before("insertText", "字"); // Browser engines may follow compositionend with committed input.
      await surface.flushSharedInput();
      const composed = (await port.flush()).current.html === '<p><b>XY字c</b></p>';
      before("historyUndo"); await surface.flushSharedInput();
      const oneUndo = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("update", "消"); composition("end", "");
      await surface.flushSharedInput();
      const cancelled = (await port.flush()).current.html === '<p><b>XYc</b></p>';
      composition("start", ""); composition("end", "終");
      await surface.flushSharedInput();
      const noUpdate = (await port.flush()).current.html === '<p><b>XY終c</b></p>';
      receiver.value = "Z";
      receiver.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "Z", bubbles: true }));
      await surface.flushSharedInput();
      const uncancelable = (await port.flush()).current.html === '<p><b>XY終Zc</b></p>' && receiver.value === "";
      surface.setEditable(false);
      const readOnly = receiver.readOnly;
      const cleanView = content.querySelector("textarea") === null && content.contentEditable === "false";
      return { prevented, typed, composed, oneUndo, cancelled, noUpdate, uncancelable, readOnly, cleanView, noFailures: failures.length === 0 };
    }
    mount.unmount();
    const stale = String(await port.input({ type: "insert-text", text: "late" }).catch(error => error)).includes("retired");
    await environment.retirement.settled();
    return { preparedDetached, echo, rendered, selected, mutationsRejected: mutationsRejected === 4, browserDisabled, stale, finalBytes: changed.current.source === '<p><b>Xc</b></p>' };
  } finally { if (!interactive) { release(); surface.dispose(); environment.dispose(); await environment.retirement.settled(); host.remove(); } }
}
