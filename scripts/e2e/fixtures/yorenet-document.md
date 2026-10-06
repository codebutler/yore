# YoreNet document check

The **same document** reaches both browsers.

## Server output

<p id="request">Query: <?= Req.query("note") || "none" ?>; POST: <?= Req.post("note") || "none" ?></p>

| Feature | State |
| --- | --- |
| Markdown | Compiled on publisher |
| Wren | Executed on publisher |

<a id="relative" href="result.md?note=relative">Relative link</a>
<a id="explicit" href="yore://{{HOST}}/compare/result.md?note=explicit">Yore link</a>
<a id="key-link" href="yore://{{KEY}}/compare/result.md?note=key">Public-key link</a>

<form id="get-form" method="get" action="yore://{{HOST}}/compare/result.md">
<input name="note" value="Hello world + café"><button>GET</button>
</form>
<form id="post-form" method="post" action="yore://{{HOST}}/compare/result.md?note=action">
<input name="note" value="Hello world + café"><button>POST</button>
</form>

<select id="choice"><option>First</option><option>Second</option></select>
<input id="check" type="checkbox" checked><label for="check">Checked</label>
<input id="keep" value="Keep selection">
<input id="authored" style="background:#ffe6f0;color:#a00050;border:2px dashed #a00050;font-family:serif" value="Site styling wins">

<script>document.documentElement.dataset.clientScript = 'ran'</script>
<button id="inline-script" onclick="document.documentElement.dataset.clientScript='ran'">Inline handler</button>

<form id="override-form" method="post" action="missing.md"><button name="note" value="Override" formmethod="get" formaction="yore://{{HOST}}/compare/result.md">Submitter override</button></form>
