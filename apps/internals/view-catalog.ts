// view-catalog.ts — the Catalog tab: three sub-tabs (Apps / File types / URL
// schemes) over the static app-registry catalog, each an OS DataTable with
// the classic persist keys. Static per open (the catalog doesn't change at
// runtime).

import {
  Box,
  StatusBar,
  DataTable,
  signal,
  Button,
  Icon,
  accentColor as accent,
  foregroundColor as fg,
  transparentColor as transparent,
  type Widget,
  Style,
  Segmented,
} from "../../sdk/gui/toolkit.ts";
import { openApp } from "../../sdk/system/apps.ts";
import {
  catalogAppRows,
  fileTypeRows,
  schemeRows,
  catalogFooter,
  type CatalogAppRow,
} from "./catalog.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";

export function buildCatalogTab(): Box {
  const sub = signal("apps");
  const subTabs = new Segmented(
    [
      { value: "apps", label: "Apps" },
      { value: "types", label: "File types" },
      { value: "schemes", label: "URL schemes" },
    ],
    { variant: "subtle" },
  )
    .bindValue(sub)
    .onChange((value) => {
      sub.set(value);
    });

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

function buildAppsSub(): DataTable {
  return new DataTable()
    .persist("internals.catalog.apps")
    .columns([
      { id: "icon", header: "", sortable: false, resizable: false, width: 32 },
      { id: "id", header: "ID", sortable: true, width: 160 },
      { id: "label", header: "Label", sortable: true, width: 160 },
      { id: "kind", header: "Kind", sortable: true, width: 90 },
      { id: "cat", header: "Category", sortable: true, width: 110 },
      { id: "opens", header: "Opens", sortable: true, width: 140 },
      { id: "schemes", header: "Schemes", sortable: true, width: 140 },
    ])
    .data(
      catalogAppRows().map((r) => ({
        id: r.id,
        cells: [
          // Manifest icons are "px-<name>" classes; Icon() takes the bare name.
          r.icon
            ? new Icon(r.icon.replace(/^px-/, ""))
                .size(18)
                .mR(8)
                .lineAlign("middle")
                .foreground(fg(0.85))
            : "",
          launchCell(r),
          r.label || "",
          r.kind || "",
          r.category || "",
          r.opensStr,
          r.schemesStr,
        ],
        sortKeys: ["", r.id],
      })),
    );
}

// .mon-apps-launch — the classic link-styled launch button (chromeless,
// accent underline that brightens on hover).
function launchCell(r: CatalogAppRow): Widget {
  return new Button(r.id)
    .minW(0)
    .p(0)
    .noBorder()
    .background(transparent())
    .size(15)
    .foreground(accent(0.95))
    .underline(true, accent(0.4))
    .hover(new Style().background(transparent()).underline(accent(0.95)))
    .active(new Style().background(transparent()))
    .tooltip(`Launch ${r.id}`)
    .onClick(() => void openApp(r.id));
}

function buildTypesSub(): DataTable {
  return new DataTable()
    .persist("internals.catalog.types")
    .columns([
      { id: "type", header: "Type", sortable: true, width: 140 },
      { id: "handler", header: "Handler", sortable: true, width: 180 },
      { id: "others", header: "Also opens", sortable: true, width: 240 },
    ])
    .data(fileTypeRows().map((r, i) => ({ id: String(i), cells: [r.type, r.handler, r.others] })));
}

function buildSchemesSub(): DataTable {
  return new DataTable()
    .persist("internals.catalog.schemes")
    .columns([
      { id: "scheme", header: "Scheme", sortable: true, width: 140 },
      { id: "handler", header: "Handler", sortable: true, width: 180 },
      { id: "source", header: "Source", sortable: true, width: 120 },
    ])
    .data(schemeRows().map((r, i) => ({ id: String(i), cells: [r.scheme, r.handler, r.source] })));
}
