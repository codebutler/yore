export async function probeRichInlineLineHeight() {
  const host=document.createElement("div");host.style.cssText="position:fixed;visibility:hidden;font-size:20px;line-height:1.2;width:500px";
  const span=document.createElement("span");span.style.fontSize="2em";span.textContent="word";host.append(span);document.body.append(host);
  try {
    const results=[];
    for(const[lineHeight,expected]of [["80px",80],["4",160],["0",24]]) {
      span.style.lineHeight=lineHeight;
      const height=host.getBoundingClientRect().height;
      if(Math.abs(height-expected)>.001)throw new Error(`${lineHeight}: ${height}/${expected}`);
      results.push({lineHeight,height});
    }
    return{checks:results.length,passed:true,results};
  } finally {host.remove();}
}
