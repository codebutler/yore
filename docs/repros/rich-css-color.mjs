// Concrete sRGB color math compared with Chromium's computed values.
export async function probeRichCssColors() {
  const {richCssColor} = await import("/sdk/platform/renderer/rich-css-color.ts");
  const element = document.createElement("span"); element.style.display="none"; document.body.append(element);
  let checks=0;
  try {
    for(const value of ["#1234","#abcdef80","rgb(100% 0% 50% / 25%)","rgba(300,-10,128,2)","hsl(120deg 100% 25% / .5)","hsl(-.5turn,100%,50%)","hsl(400grad 50% 25%)","transparent","rebeccapurple",String.raw`r\67 b(255 0 0)`]) {
      element.style.color=value;
      const actual=getComputedStyle(element).color.match(/[\d.]+/g).map(Number);
      if(actual.length===3) actual.push(1);
      const resolved=richCssColor(value), expected=[...resolved.rgb,resolved.opacity];
      for(let i=0;i<4;i++) {
        // Chromium serializes sRGB channels as bytes and alpha to three decimals.
        if(Math.abs(actual[i]-expected[i]) > (i===3 ? .002 : .51)) throw new Error(`${value} channel ${i}: ${actual[i]} / ${expected[i]}`);
        checks++;
      }
    }
    return {checks,passed:true};
  } finally {element.remove();}
}
