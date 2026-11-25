#!/usr/bin/env python3
"""Paced archive.org client shared by every census-phonebooks process.

One request at a time across processes (fcntl lock), at least 2.5 s apart
(timestamp file), backoff 30/60/120 s on 429 or 5xx. Generic User-Agent.
Metadata only: advancedsearch and /metadata/<id>.

  ia.py search '<query>' [rows]     -> identifier \t title \t mediatype \t date \t item_size
  ia.py meta <identifier>           -> selected metadata JSON (no file contents)
"""
import fcntl, json, sys, time, urllib.parse, urllib.request, urllib.error

LOCK = "/tmp/claude/pbtools/ia.lock"
STAMP = "/tmp/claude/pbtools/ia.stamp"
UA = "Mozilla/5.0 (compatible)"
GAP = 2.5

def get(url):
    with open(LOCK, "a+") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        for wait in (0, 30, 60, 120):
            if wait:
                time.sleep(wait)
            try:
                last = float(open(STAMP).read() or 0)
            except Exception:
                last = 0
            d = time.time() - last
            if d < GAP:
                time.sleep(GAP - d)
            import subprocess
            r = subprocess.run(["curl", "-sS", "-A", UA, "--max-time", "60", "-w", "\n%{http_code}", url], capture_output=True)
            open(STAMP, "w").write(str(time.time()))
            if r.returncode != 0:
                # Connection-level failure (sandbox proxy denial, DNS): fail fast, never hold the lock.
                raise SystemExit(f"curl exit {r.returncode}: {r.stderr.decode()[:200]} (in a sandbox, pass allowed_domains archive.org)")
            body, _, code = r.stdout.rpartition(b"\n")
            code = int(code or 0)
            if code == 200:
                return body
            if code == 429 or code >= 500:
                sys.stderr.write(f"HTTP {code}, backing off\n")
                continue
            raise SystemExit(f"HTTP {code}: {url}")
        raise SystemExit(f"failed after retries: {url}")

def search(q, rows=50):
    url = "https://archive.org/advancedsearch.php?" + urllib.parse.urlencode(
        [("q", q), ("fl[]", "identifier"), ("fl[]", "title"), ("fl[]", "mediatype"),
         ("fl[]", "date"), ("fl[]", "item_size"), ("rows", str(rows)), ("output", "json")])
    j = json.loads(get(url))
    return j["response"]["numFound"], j["response"]["docs"]

def meta(ident):
    j = json.loads(get("https://archive.org/metadata/" + urllib.parse.quote(ident)))
    m = j.get("metadata", {})
    keep = {k: m.get(k) for k in ("identifier", "title", "date", "publisher", "creator", "description", "subject", "mediatype", "collection", "language")}
    d = keep.get("description")
    if isinstance(d, str): keep["description"] = d[:1200]
    files = j.get("files", [])
    keep["files"] = [(f.get("name"), f.get("size")) for f in files if f.get("source") == "original"][:40]
    keep["item_size"] = j.get("item_size")
    return keep

if __name__ == "__main__":
    if sys.argv[1] == "search":
        n, docs = search(sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 50)
        print(f"# numFound {n}")
        for d in docs:
            t = d.get("title"); t = t if isinstance(t, str) else str(t)
            print("\t".join([d.get("identifier",""), t[:110], str(d.get("mediatype")), str(d.get("date",""))[:10], str(d.get("item_size",""))]))
    elif sys.argv[1] == "meta":
        print(json.dumps(meta(sys.argv[2]), indent=1, ensure_ascii=False))
