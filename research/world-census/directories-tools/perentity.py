import json, sys, os, importlib.util
spec = importlib.util.spec_from_file_location("ia", "/tmp/claude/pbtools/ia.py"); ia = importlib.util.module_from_spec(spec); spec.loader.exec_module(ia)
E = json.load(open("/tmp/claude/census-phonebooks/research/world-census/entities.json"))["entities"]
LT = {
 "en": ['telephone','phone','"yellow pages"','directory','phonebook','kompass'],
 "de": ['telefonbuch','"gelbe seiten"','telefonverzeichnis','branchenbuch'], "fr": ['annuaire','"pages jaunes"','minitel'],
 "nl": ['telefoongids','"gouden gids"'], "es": ['"guía telefónica"','"guia telefonica"','"páginas amarillas"','"paginas amarillas"'],
 "pt": ['"lista telefónica"','"lista telefonica"','"páginas amarelas"'], "it": ['"elenco telefonico"','"pagine gialle"'],
 "sv": ['telefonkatalog','"gula sidorna"'], "nb": ['telefonkatalog','"gule sider"'], "nn": ['telefonkatalog'], "da": ['telefonbog','"gule sider"'],
 "fi": ['puhelinluettelo'], "pl": ['"książka telefoniczna"','"panorama firm"'], "cs": ['"telefonní seznam"'], "sk": ['"telefónny zoznam"'],
 "hu": ['telefonkönyv'], "ru": ['"телефонный справочник"','справочник'], "uk": ['"телефонний довідник"'], "be": ['даведнік'],
 "el": ['"τηλεφωνικός κατάλογος"'], "tr": ['"telefon rehberi"'], "ja": ['電話帳','タウンページ'], "zh": ['电话','黄页','電話'],
 "ko": ['전화번호부'], "ar": ['"دليل الهاتف"','دليل'], "he": ['"ספר טלפונים"'], "ro": ['"carte de telefon"','"pagini aurii"'],
 "bg": ['"телефонен указател"'], "sr": ['"телефонски именик"','imenik'], "hr": ['imenik'], "sl": ['imenik'], "sh": ['imenik'], "bs": ['imenik'], "mk": ['именик'],
 "sq": ['"numrat e telefonit"'], "et": ['telefoniraamat'], "lv": ['"tālruņu grāmata"'], "lt": ['"telefonų knyga"'],
 "is": ['símaskrá'], "fo": ['telefonbók'], "ca": ['"guia telefònica"'], "eu": ['telefono'], "gl": ['"guía telefónica"'],
 "ms": ['"buku telefon"','"halaman kuning"'], "id": ['"buku telepon"','"halaman kuning"'], "th": ['สมุดโทรศัพท์'], "vi": ['"danh bạ điện thoại"'],
 "fa": ['"دفترچه تلفن"','"راهنمای تلفن"'], "hi": ['निर्देशिका'], "tl": ['directory'], "mt": ['direttorju'], "ga": ['eolaí'], "cy": ['cyfeiriadur'],
 "af": ['telefoongids','"goue gids"'], "sw": ['simu'],
}
os.makedirs("/tmp/claude/pbtools/sweep", exist_ok=True)
path = "/tmp/claude/pbtools/sweep/perentity.jsonl"
done = set()
if os.path.exists(path):
    for l in open(path): done.add(json.loads(l)["entity"])
out = open(path, "a")
only = set(sys.argv[1:])
for e in E:
    if e["id"] in done or (only and e["id"] not in only): continue
    names = {e["name"]} | {n["name"] for n in e["names"]} | {l["name"] for l in e["local"]}
    names = [n for n in names if n and len(n) > 2][:8]
    nq = " OR ".join(f'"{n}"' for n in names)
    langs = ["en"] + [l for l in e["langs"] if l != "en"]
    terms = []
    for l in langs: terms += LT.get(l, [])
    tq = " OR ".join(dict.fromkeys(terms))
    q = f'(title:({nq}) OR subject:({nq}) OR description:({nq})) AND (title:({tq}) OR subject:({tq})) AND mediatype:(software OR data)'
    try:
        n, docs = ia.search(q, 60); err = None
    except SystemExit as ex:
        n, docs, err = None, [], str(ex)
    rec = {"entity": e["id"], "langs": langs, "query": q, "numFound": n, "error": err,
           "docs": [{"id": d.get("identifier"), "title": (d.get("title") if isinstance(d.get("title"), str) else str(d.get("title")))[:140], "date": str(d.get("date", ""))[:10], "size": d.get("item_size")} for d in docs]}
    out.write(json.dumps(rec, ensure_ascii=False) + "\n"); out.flush()
print("done")
