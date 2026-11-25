# nam-car: corrections to search-terms.json (2026-11-25)

Checked against Wikipedia reads (https://xx.wikipedia.org/wiki/…, robots-allowed) and what the archive.org, DataCite and Dataverse searches returned.

| Language | Term | Finding | Evidence |
|---|---|---|---|
| ht | `kat` (map) | The word exists: ht.wikipedia has an article "Kat". `kat lari`, `kat dijital`, `done GIS`, `planifikatè wout` could not be confirmed: there is no ht.wikipedia article on road maps or digital maps (`Kat_jeyografik` is a 404). The Creole queries returned 0–1 archive.org items, so recall in `ht` is low whatever the term. | https://ht.wikipedia.org/wiki/Kat |
| kl | `nunap assinga`, `aqqusinernut nunap assinga` | Not confirmed. kl.wikipedia has no article at `Nunap_assinga` or `Kalaallit_Nunaat` (404), so no Greenlandic term could be checked. Only `kl` hit across archive.org, DataCite and Dataverse was one unrelated DataCite record. Greenland's own maps are published in Danish (Asiaq, KMS/GEUS), so `da` is the productive language. | https://kl.wikipedia.org/wiki/Nunap_assinga |
| pap | `mapa di kaya`, `mapa digital` | Not confirmed. pap.wikipedia has no `Mapa` article (404). The Papiamento archive.org query "mapa OR kaart" matched ~650 aerial-photo and map-scan items of Aruba (DLV-DIG, BNA-DIG), so `kaart`/`mapa` work as search words; the more specific phrases were not tested. | https://pap.wikipedia.org/wiki/Mapa |
| nl | `plattegrond` | Confirmed (nl.wikipedia "Plattegrond"). Add `Topografische kaart` (the series title of the Aruba and Netherlands Antilles 1:25,000 maps). | https://nl.wikipedia.org/wiki/Plattegrond |
| fr | `carte numérique`, `BD CARTO` | Confirmed. For the overseas departments add `BD TOPO`, `BD ORTHO`, `BD PARCELLAIRE` and the department codes `971`, `972`, `975`: BnF records are titled "BD Topo. 971, Guadeloupe". | https://catalogue.bnf.fr/api/SRU (queries in the findings) |
| es | `cartografía digital` | Confirmed in practice (CEPAL, ICM and ONE documents use it). Add `Marco Geoestadístico` and `cartografía censal` for census geography. | search results in the findings |
| da | `digitalt kort` | Confirmed. Add `kortdata`, `topografisk kort 1:250.000`, `grundkort` (Asiaq's term for its town and settlement base map). | https://da.wikipedia.org/wiki/Geodatastyrelsen |
