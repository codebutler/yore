import json, sys, os
sys.path.insert(0, "/tmp/claude/pbtools")
import importlib.util
spec = importlib.util.spec_from_file_location("ia", "/tmp/claude/pbtools/ia.py"); ia = importlib.util.module_from_spec(spec); spec.loader.exec_module(ia)
TERMS = {
 "en": ['"telephone directory"','"phone directory"','"phone book"','phonebook','"yellow pages"','"white pages"','"business directory"','kompass','"trade directory"','"directory enquiries"','phonedisc','infobel'],
 "de": ['telefonbuch','"gelbe seiten"','"das örtliche"','"d-info"','klicktel','telefonverzeichnis','branchenbuch','"tele-info"','"telefon-cd"','teleauskunft'],
 "fr": ['annuaire','"pages jaunes"','"pages blanches"','minitel','"annuaire électronique"','"annuaire téléphonique"','"annuaire des entreprises"'],
 "nl": ['telefoongids','"gouden gids"','"cd-foon"','"de telefoongids"'],
 "es": ['"guía telefónica"','"guia telefonica"','"páginas amarillas"','"paginas amarillas"','"páginas blancas"'],
 "pt": ['"lista telefónica"','"lista telefonica"','"páginas amarelas"','"paginas amarelas"'],
 "it": ['"elenco telefonico"','"elenchi telefonici"','"pagine gialle"','"pagine bianche"','"pagine utili"'],
 "sv": ['telefonkatalogen','telefonkatalog','"gula sidorna"','telefonbok','eniro'],
 "no": ['telefonkatalogen','"gule sider"','"telefon-cd"'],
 "da": ['telefonbog','"de gule sider"','krak'],
 "fi": ['puhelinluettelo','"keltaiset sivut"'],
 "pl": ['"książka telefoniczna"','"ksiazka telefoniczna"','"panorama firm"','"spis abonentów"'],
 "cs": ['"telefonní seznam"','"zlaté stránky"'],
 "hu": ['telefonkönyv','"arany oldalak"'],
 "ru": ['"телефонный справочник"','"справочник предприятий"','"желтые страницы"','2gis'],
 "el": ['"τηλεφωνικός κατάλογος"','"χρυσός οδηγός"','ote'],
 "tr": ['"telefon rehberi"','"altın sayfalar"'],
 "ja": ['電話帳','タウンページ','ハローページ'],
 "zh": ['电话号码簿','电话簿','黄页','電話簿'],
 "ko": ['전화번호부'],
 "ar": ['"دليل الهاتف"','"telephone directory 101"'],
 "he": ['"ספר טלפונים"','"דפי זהב"'],
}
out = open("/tmp/claude/pbtools/sweep/global.tsv", "a")
done = set(l.split("\t")[0] for l in open("/tmp/claude/pbtools/sweep/global.tsv") if l.strip()) if os.path.exists("/tmp/claude/pbtools/sweep/global.tsv") else set()
for lang, ts in TERMS.items():
    for t in ts:
        q = f'(title:({t}) OR subject:({t})) AND mediatype:(software OR data)'
        key = f"{lang}|{t}"
        if key in done: continue
        try:
            n, docs = ia.search(q, 100)
        except SystemExit as e:
            out.write(f"{key}\tERROR\t{e}\n"); out.flush(); continue
        out.write(f"{key}\tnumFound={n}\t{q}\n")
        for d in docs:
            ti = d.get("title"); ti = ti if isinstance(ti, str) else str(ti)
            out.write(f"{key}\t{d.get('identifier','')}\t{ti[:140]}\t{d.get('mediatype')}\t{str(d.get('date',''))[:10]}\t{d.get('item_size','')}\n")
        out.flush()
print("done")
