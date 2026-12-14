"""Write the provenance and required notices next to the original source guides."""

import json
from pathlib import Path

CATALOG = "https://open.canada.ca/data/en/dataset/"
RNF = {
    "2001": (
        "May 2001",
        "https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/index-2011-eng.cfm?year=01",
    ),
    "2005": ("June 2005", "0bf53138-3336-4e8d-b9d9-ff87c4b40888"),
    "2006": ("1 January 2006", "a5f6a2ec-7135-4205-a367-d31184472b2b"),
    "2007": ("July 2007", "1633df33-b293-4dcf-a7af-b095e4d01291"),
}


def write_metadata(directory: Path, year: str):
    reference, record = RNF[year]
    record_url = record if record.startswith("http") else CATALOG + record
    title = f"{year} Road Network File" + (" (RNF)" if year != "2007" else "")
    meta = {
        "year": year,
        "reference": reference,
        "source": f"Source: Geography Division, Statistics Canada, {title}, 92-500-XWE/F",
        "geography": "Adapted from Statistics Canada, Road Network and Geographic Attribute File, 2006 Census.",
        "permission": "Reproduced with the permission of Statistics Canada",
        "endorsement": "The incorporation of data sourced from Statistics Canada within this product shall not be construed as constituting an endorsement by Statistics Canada of such product.",
        "licence": "Contains information licensed under the Open Government Licence – Canada.",
        "terms": "https://open.canada.ca/en/open-government-licence-canada",
        "records": [record_url, CATALOG + "d14af522-9f66-41ae-9a48-81a23b818f94"],
        "limitations": "Historic census centrelines. Road class and subdivision sides are supplemented only on matching oriented 2006 geometry. Civic ranges may be imputed. Freeway overpasses share endpoints with the streets below, so directions are unavailable.",
    }
    (directory / "edition.json").write_text(json.dumps(meta, indent=2))
