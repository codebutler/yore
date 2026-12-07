#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

MS_DOCS=(
  MS-SMB2
  MS-SMB
  MS-CIFS
  MS-NLMP
  MS-SPNG
  MS-FSCC
  MS-SRVS
  MS-RAP
  MS-BRWS
  MS-RPCE
  MS-DTYP
  MS-ERREF
)

RFCS=(
  1001
  1002
  4178
  6762
  6763
)

HAS_PDFTOTEXT=0
if command -v pdftotext >/dev/null 2>&1; then
  HAS_PDFTOTEXT=1
else
  echo "note: pdftotext not found; skipping .txt extraction (install poppler for searchable text)" >&2
fi

for doc in "${MS_DOCS[@]}"; do
  pdf="${DIR}/${doc}.pdf"
  txt="${DIR}/${doc}.txt"
  url="https://winprotocoldoc.z19.web.core.windows.net/${doc}/%5B${doc}%5D.pdf"
  if [[ ! -s "${pdf}" ]]; then
    echo "fetching ${doc}.pdf..."
    curl -fsSL "${url}" -o "${pdf}.tmp"
    mv "${pdf}.tmp" "${pdf}"
  fi
  if [[ "${HAS_PDFTOTEXT}" -eq 1 && ( ! -s "${txt}" || "${pdf}" -nt "${txt}" ) ]]; then
    echo "extracting ${doc}.txt..."
    pdftotext -layout "${pdf}" "${txt}.tmp"
    mv "${txt}.tmp" "${txt}"
  fi
done

for rfc in "${RFCS[@]}"; do
  txt="${DIR}/rfc${rfc}.txt"
  url="https://www.rfc-editor.org/rfc/rfc${rfc}.txt"
  if [[ ! -s "${txt}" ]]; then
    echo "fetching rfc${rfc}.txt..."
    curl -fsSL "${url}" -o "${txt}.tmp"
    mv "${txt}.tmp" "${txt}"
  fi
done

echo "done: specs ready in ${DIR}"
