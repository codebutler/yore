// view-catalog.ts — the Catalog tab: three sub-tabs (Apps / File types / URL
// schemes) over the static app-registry catalog, each an OS DataTable with
// the classic persist keys. Static per open (the catalog doesn't change at
// runtime).

import {
  Box,
  StatusBar,
  DataTable,
  TabbedPane,
  signal,
  bindWidget,
  Button,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  transparentColor as transparent,
  type Widget,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { openApp } from "../../sdk/system/apps.ts";
import {
  catalogAppRows,
  fileTypeRows,
  schemeRows,
  catalogFooter,
  type CatalogAppRow,
  type FileTypeRow,
  type SchemeRow,
} from "./catalog.ts";

export function buildCatalogTab(): Box {
  const sub = signal("apps");
  const subTabs = new TabbedPane(
    [
      { value: "apps", label: "Apps" },
      { value: "types", label: "File types" },
      { value: "schemes", label: "URL schemes" },
    ],
    { variant: "subtle" },
  )
    .bindValue(sub)
    .onChange((value) => sub.set(value));

  const body = bindWidget(() => {
    if (sub.get() === "apps") return buildAppsSub();
    if (sub.get() === "types") return buildTypesSub();
    return buildSchemesSub();
  })
    .flexCol()
    .grow()
    .minH(0);

  const footer = new StatusBar().text(catalogFooter());

  return new Box().flexCol().fill().minH(0).child(subTabs).child(body).child(footer);
}

function buildAppsSub(): DataTable<CatalogAppRow> {
  return new DataTable<CatalogAppRow>()
    .persist("internals.catalog.apps")
    .columns([
      {
        id: "icon",
        header: "",
        accessor: () => "",
        sortable: false,
        resizable: false,
        width: 32,
        cell: (r) =>
          // Manifest icons are "px-<name>" classes; Icon() takes the bare name.
          r.icon
            ? new Icon(r.icon.replace(/^px-/, ""))
                .size(18)
                .mR(8)
                .lineAlign("middle")
                .color(fg(0.85))
            : "",
      },
      {
        id: "id",
        header: "ID",
        accessor: (r) => r.id,
        sortable: true,
        width: 160,
        cell: launchCell,
      },
      { id: "label", header: "Label", accessor: (r) => r.label || "", sortable: true, width: 160 },
      { id: "kind", header: "Kind", accessor: (r) => r.kind || "", sortable: true, width: 90 },
      {
        id: "cat",
        header: "Category",
        accessor: (r) => r.category || "",
        sortable: true,
        width: 110,
      },
      { id: "opens", header: "Opens", accessor: (r) => r.opensStr, sortable: true, width: 140 },
      {
        id: "schemes",
        header: "Schemes",
        accessor: (r) => r.schemesStr,
        sortable: true,
        width: 140,
      },
    ])
    .data(catalogAppRows());
}

// .mon-apps-launch — the classic link-styled launch button (chromeless,
// accent underline that brightens on hover).
function launchCell(r: CatalogAppRow): Widget {
  return new Button(r.id)
    .minW(0)
    .p(0)
    .borderNone()
    .bg(transparent())
    .size(15)
    .color(accent(0.95))
    .underline(accent(0.4))
    .hover(new Style().bg(transparent()).underline(accent(0.95)))
    .active(new Style().bg(transparent()))
    .tooltip(`Launch ${r.id}`)
    .onClick(() => void openApp(r.id));
}

function buildTypesSub(): DataTable<FileTypeRow> {
  return new DataTable<FileTypeRow>()
    .persist("internals.catalog.types")
    .columns([
      { id: "type", header: "Type", accessor: (r) => r.type, sortable: true, width: 140 },
      { id: "handler", header: "Handler", accessor: (r) => r.handler, sortable: true, width: 180 },
      { id: "others", header: "Also opens", accessor: (r) => r.others, sortable: true, width: 240 },
    ])
    .data(fileTypeRows());
}

function buildSchemesSub(): DataTable<SchemeRow> {
  return new DataTable<SchemeRow>()
    .persist("internals.catalog.schemes")
    .columns([
      { id: "scheme", header: "Scheme", accessor: (r) => r.scheme, sortable: true, width: 140 },
      { id: "handler", header: "Handler", accessor: (r) => r.handler, sortable: true, width: 180 },
      { id: "source", header: "Source", accessor: (r) => r.source, sortable: true, width: 120 },
    ])
    .data(schemeRows());
}
