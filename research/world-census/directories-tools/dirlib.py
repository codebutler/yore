"""Helpers for writing the `directories` block of a census findings file.

  import sys; sys.path.insert(0, "/tmp/claude/pbtools"); import dirlib as d
  d.product("220-FRA", dict(id=..., name=..., ...))   # adds or replaces by id
  d.search("220-FRA", dict(id=..., where=..., query=..., language="fr", result="hit", sources=[...], note=...))
  d.state("220-FRA", "found", note="...", coveredBy=[...])
  d.manual("220-FRA", dict(source=..., url=..., reason="robots", note=...))
  d.problem("220-FRA", dict(host=..., query=..., error=..., attempts=[...], language="fr"))
  d.validate("220-FRA")

Product fields: see research/world-census/types.ts DirectorySource. Defaults
filled when absent: extent national, licence null, languages ["en"],
verified True, origin agent/<region>/today, availability unknown.
"""
import json, os, subprocess, datetime
ROOT = "/tmp/claude/census-phonebooks/research/world-census"
TODAY = "2026-11-25"
REGION = os.environ.get("DIR_REGION", "directories")

def _path(e): return f"{ROOT}/findings/{e}.json"
def load(e): return json.load(open(_path(e)))
def save(e, f):
    with open(_path(e), "w") as fh:
        json.dump(f, fh, indent=2, ensure_ascii=False); fh.write("\n")
def _block(f):
    d = f.get("directories")
    if d is None:
        d = {"state": "not-searched", "products": [], "searches": [], "manual": [], "researchedBy": [], "updated": TODAY}
        f["directories"] = d
    if REGION not in d["researchedBy"]: d["researchedBy"].append(REGION)
    d["updated"] = TODAY
    return d
def fields(classification="unknown", geocodes="unknown", finePostcode="unknown", houseNumbers="unknown", fax="unknown", note=None):
    x = {"classification": classification, "geocodes": geocodes, "finePostcode": finePostcode, "houseNumbers": houseNumbers, "fax": fax}
    if note: x["classificationNote"] = note
    return x
def records(total=None, business=None, residential=None, basis="unknown", note=None):
    x = {"total": total, "business": business, "residential": residential, "basis": basis}
    if note: x["note"] = note
    return x
def avail(state="unknown", url=None, method="none", checked=TODAY):
    return {"state": state, "url": url, "checked": checked if url else None, "method": method}
def product(e, p):
    f = load(e); d = _block(f)
    base = {"extent": "national", "licence": None, "languages": ["en"], "verified": True,
            "origin": {"kind": "agent", "region": REGION, "date": TODAY},
            "records": records(), "fields": fields(), "availability": avail(), "decode": "not-decoded"}
    base.update(p)
    d["products"] = [x for x in d["products"] if x["id"] != base["id"]] + [base]
    save(e, f)
def search(e, s):
    f = load(e); d = _block(f)
    base = {"date": TODAY, "language": "en", "origin": {"kind": "agent", "region": REGION}}
    base.update(s)
    d["searches"] = [x for x in d["searches"] if x["id"] != base["id"]] + [base]
    save(e, f)
def manual(e, m):
    f = load(e); d = _block(f)
    d["manual"] = [x for x in d["manual"] if not (x["source"] == m["source"] and x["url"] == m["url"])] + [m]
    save(e, f)
def problem(e, p):
    f = load(e)
    base = {"category": "directories"}; base.update(p)
    f.setdefault("problems", [])
    if base not in f["problems"]: f["problems"].append(base)
    save(e, f)
def state(e, st, note=None, coveredBy=None):
    f = load(e); d = _block(f)
    d["state"] = st
    if note is not None: d["note"] = note
    if coveredBy is not None: d["coveredBy"] = coveredBy
    save(e, f)
def validate(*es):
    r = subprocess.run(["bun", f"{ROOT}/validate.ts", *es], capture_output=True, text=True)
    print(r.stdout.strip(), r.stderr.strip()[-3000:])
    return r.returncode == 0
