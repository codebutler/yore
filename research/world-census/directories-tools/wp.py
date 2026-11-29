#!/usr/bin/env python3
"""Read a Wikipedia article as plain text: GET /wiki/<Title> (robots-allowed;
/w/ and /api/ are disallowed). Paced 1.5 s across processes. Generic UA.

  wp.py <lang> '<Title>' [maxchars]   -> plain text (first maxchars, default 6000)
  wp.py <lang> '<Title>' --grep <regex>  -> matching sentences only
"""
import fcntl, html, re, sys, time, urllib.parse, urllib.request, urllib.error
LOCK="/tmp/claude/pbtools/wp.lock"; STAMP="/tmp/claude/pbtools/wp.stamp"; GAP=1.5
def get(url):
    with open(LOCK,"a+") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        try: last=float(open(STAMP).read() or 0)
        except Exception: last=0
        d=time.time()-last
        if d<GAP: time.sleep(GAP-d)
        import subprocess
        r=subprocess.run(["curl","-sS","-L","-A","Mozilla/5.0 (compatible)","--max-time","40","-w","\n%{http_code} %{url_effective}",url],capture_output=True)
        if r.returncode!=0: b=f"HTTP 000 curl exit {r.returncode}: {r.stderr.decode()[:150]}"; final=url
        else:
            out=r.stdout.decode("utf-8","replace"); b,_,tail=out.rpartition("\n"); code,_,final=tail.partition(" ")
            if code!="200": b=f"HTTP {code}"
        open(STAMP,"w").write(str(time.time()))
        return b, final
lang, title = sys.argv[1], sys.argv[2]
url=f"https://{lang}.wikipedia.org/wiki/"+urllib.parse.quote(title.replace(" ","_"))
body, final = get(url)
if body.startswith("HTTP "): print(body, url); sys.exit(1)
m=re.search(r'<div id="mw-content-text".*?>(.*)<div id="catlinks"', body, re.S)
t=m.group(1) if m else body
t=re.sub(r'<(script|style)[^>]*>.*?</\1>','',t,flags=re.S)
t=re.sub(r'<sup[^>]*class="reference".*?</sup>','',t,flags=re.S)
t=re.sub(r'<[^>]+>',' ',t); t=html.unescape(t); t=re.sub(r'[ \t]+',' ',t); t=re.sub(r'\n\s*\n+','\n',t)
print("URL", final)
if len(sys.argv)>3 and sys.argv[3]=="--grep":
    rx=re.compile(sys.argv[4],re.I)
    for s in re.split(r'(?<=[.!?])\s+',t):
        if rx.search(s): print("-", s.strip()[:400])
else:
    print(t[:int(sys.argv[3]) if len(sys.argv)>3 else 6000])
