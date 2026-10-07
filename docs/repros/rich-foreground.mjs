export async function probeRichForeground() {
  const {resolveRichForeground} = await import("/sdk/platform/renderer/rich-foreground.ts");
  const {richCssColor} = await import("/sdk/platform/renderer/rich-css-color.ts");
  const {richTextColorAttribute,richTextColorValue} = await import("/sdk/platform/renderer/rich-text-color-value.ts");
  const {applyRichTextColor} = await import("/sdk/platform/renderer/dom/rich-text-color.ts");
  const {cssColor} = await import("/sdk/platform/renderer/dom/css-color.ts");
  const {richTextOptions} = await import("/sdk/platform/renderer/dom/rich-text-recipes.ts");
  const host=document.createElement("div");host.style.cssText="position:fixed;visibility:hidden";
  const root=host.attachShadow({mode:"open"});const sheet=document.createElement("style");sheet.textContent=richTextOptions("word-processor",()=>false).contentCss;root.append(sheet);
  const editor=document.createElement("div");editor.className="write-editor";root.append(editor);document.body.append(host);
  const sample=document.createElement("span");root.append(sample);
  const measure=(tag,style,attrs={})=>{const node=document.createElement(tag);node.style.cssText=style;for(const [key,value]of Object.entries(attrs))node.setAttribute(key,value);root.append(node);const color=richCssColor(getComputedStyle(node).color);node.remove();return color;};
  let checks=0;
  try{
    const environment={initial:measure("span","color:initial"),link:measure("a","",{href:"#test"}),mark:measure("mark",""),css:richCssColor};
    const parent={token:"foreground",opacity:1};
    const semantic={[richTextColorAttribute]:richTextColorValue({token:"accent",opacity:.4})};
    for(const[tag,attrs]of [["span",{}],["blockquote",{}],["a",{href:"#test"}],["a",{href:"#test",style:"color:revert"}],["a",{href:"#test",style:"color:revert-layer"}],["blockquote",{style:"color:inherit"}],["mark",{}],["font",{color:"#ff00cc"}],["font",{color:"#ff00cc",style:"all:revert"}],["span",{style:"color:rgba(10,20,30,.5)"}],["span",{...semantic,style:"color:#00ff00!important"}],["span",{...semantic,style:"all:initial!important;color:#00ff00"}],["span",{...semantic,style:"color:#00ff00;all:initial"}],["span",{...semantic,style:"all:initial;color:#00ff00"}]]){
      const node=document.createElement(tag);for(const[key,value]of Object.entries(attrs))node.setAttribute(key,value);applyRichTextColor(node);editor.append(node);
      const resolved=resolveRichForeground(parent,{namespace:node.namespaceURI,tagName:node.tagName,attributes:attrs},{...environment,initial:measure("span",`color-scheme:${getComputedStyle(node).colorScheme};color:initial`)});
      sample.style.color=cssColor(resolved);
      const actual=getComputedStyle(node).color,expected=getComputedStyle(sample).color;
      if(actual!==expected)throw new Error(`${tag} ${JSON.stringify(attrs)}: ${actual}/${expected}; realized=${node.style.cssText}`);
      checks++;node.remove();
    }
    return{checks,passed:true};
  }finally{host.remove();}
}
