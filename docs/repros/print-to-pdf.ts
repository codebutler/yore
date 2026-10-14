// Save what a browser session prints, as Chrome's print dialog would: CDP
// Page.printToPDF with the document's own @page (size, margins). Use after
// docs/repros/page-print.mjs holds a print open.
//
//   bun docs/repros/print-to-pdf.ts <agent-browser session> <out.pdf>
import { $ } from "bun";
const [session, out] = process.argv.slice(2);
if (!session || !out) throw new Error("Usage: bun docs/repros/print-to-pdf.ts <session> <out.pdf>");
const cdp = (await $`bunx agent-browser --session ${session} get cdp-url`.text()).trim();
const base = cdp.replace(/^ws/, "http").replace(/\/devtools\/.*$/, "");
const targets = (await (await fetch(`${base}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
const target = targets.find((t) => t.type === "page" && /\?user=/.test(t.url))!;
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
const result = await new Promise<{ result: { data: string } }>((resolve) => {
  ws.onmessage = (m) => { const d = JSON.parse(String(m.data)); if (d.id === 1) resolve(d); };
  ws.send(JSON.stringify({ id: 1, method: "Page.printToPDF", params: { preferCSSPageSize: true, printBackground: true } }));
});
await Bun.write(out, Buffer.from(result.result.data, "base64"));
ws.close();
