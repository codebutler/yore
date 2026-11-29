import { z } from "zod";
// Real-input and visual-parity proof for the TCP/IP Settings migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Network ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  assert.deepEqual(
    await page.evaluate(async () => {
      const toolkit = await import("/sdk/gui/toolkit.ts");
      return {
        dataTable: typeof toolkit.DataTable === "function" && !("RDataTable" in toolkit),
        table: typeof toolkit.Table === "function" && !("RTable" in toolkit),
        head: typeof toolkit.TableHead === "function" && !("RTableHead" in toolkit),
        body: typeof toolkit.TableBody === "function" && !("RTableBody" in toolkit),
        row: typeof toolkit.TableRow === "function" && !("RTableRow" in toolkit),
        headerCell:
          typeof toolkit.TableHeaderCell === "function" && !("RTableHeaderCell" in toolkit),
        cell: typeof toolkit.TableCell === "function" && !("RTableCell" in toolkit),
      };
    }),
    {
      dataTable: true,
      table: true,
      head: true,
      body: true,
      row: true,
      headerCell: true,
      cell: true,
    },
  );
  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-network");
  });

  const win = page.locator('.yore-window[app="settings-network"]');
  await win.getByText("Enable virtual network", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-network"]',
  );
  await win.screenshot({ path: `${out}/pc-950-network-general.png` });

  await win.getByRole("tab", { name: "LAN", exact: true }).click();
  await win.getByText("Enable DHCP Server", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-lan.png` });

  await win.getByRole("tab", { name: "Services", exact: true }).click();
  await win.getByText("Service", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-services.png` });
  const serviceHeader = win.getByRole("columnheader", { name: "Service" });
  const serviceWidthBefore = (await serviceHeader.boundingBox())?.width;
  const resizeService = win.getByRole("separator", { name: "Resize Service" });
  const resizeBounds = await resizeService.boundingBox();
  assert.ok(resizeBounds && serviceWidthBefore);
  await page.mouse.move(
    resizeBounds.x + resizeBounds.width / 2,
    resizeBounds.y + resizeBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    resizeBounds.x + resizeBounds.width / 2 + 30,
    resizeBounds.y + resizeBounds.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  const serviceWidthAfter = (await serviceHeader.boundingBox())?.width;
  assert.ok(serviceWidthAfter && serviceWidthAfter >= serviceWidthBefore + 28);

  const ipv4Header = win.getByRole("columnheader", { name: "IPv4" });
  const ipv4Bounds = await ipv4Header.boundingBox();
  const serviceBounds = await serviceHeader.boundingBox();
  assert.ok(ipv4Bounds && serviceBounds);
  await page.mouse.move(ipv4Bounds.x + 10, ipv4Bounds.y + ipv4Bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(serviceBounds.x + 5, serviceBounds.y + serviceBounds.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  const serviceTable = win.locator('table:has(th:text-is("Service"))');
  assert.deepEqual(
    await serviceTable.evaluate((table) => {
      const header = table.querySelector("th");
      const cell = table.querySelector("td");
      const tableStyle = getComputedStyle(table);
      const headerStyle = header && getComputedStyle(header);
      const cellStyle = cell && getComputedStyle(cell);
      return {
        tags: [
          table.tagName,
          table.querySelector("thead")?.tagName,
          table.querySelector("tbody")?.tagName,
          table.querySelector("tr")?.tagName,
          header?.tagName,
          cell?.tagName,
        ],
        fontSize: tableStyle.fontSize,
        displayFont: tableStyle.fontFamily.includes("VT323"),
        headerPosition: headerStyle?.position,
        headerBox: headerStyle?.boxSizing,
        cellBox: cellStyle?.boxSizing,
        cellAlign: cellStyle?.verticalAlign,
      };
    }),
    {
      tags: ["TABLE", "THEAD", "TBODY", "TR", "TH", "TD"],
      fontSize: "15px",
      displayFont: true,
      headerPosition: "sticky",
      headerBox: "border-box",
      cellBox: "border-box",
      cellAlign: "middle",
    },
  );
  assert.deepEqual(
    await serviceTable
      .locator("th")
      .evaluateAll((headers) => headers.map((header) => header.textContent)),
    ["", "IPv4", "Service", "IPv6", ""],
  );
  const persistedColumns = z
    .looseObject({
      columnOrder: z.array(z.string()),
      columnSizing: z.looseObject({ label: z.number() }),
    })
    .parse(
      await page.evaluate(() => {
        const serialized = localStorage.getItem("yore-table.yore.settings-network.services-tcpip");
        if (serialized === null) return null;
        return /** @type {unknown} */ (JSON.parse(serialized));
      }),
    );
  assert.deepEqual(persistedColumns.columnOrder, ["status", "ipv4", "label", "ipv6", "copy"]);
  assert.ok(persistedColumns.columnSizing.label >= 178);
  await win.screenshot({ path: `${out}/pc-950-network-services-columns.png` });
  const copyButton = win.getByRole("button", { name: "Copy", exact: true }).first();
  await copyButton.click();
  await win.getByRole("button", { name: "Copied!", exact: true }).waitFor();

  await win.getByRole("tab", { name: "Internet", exact: true }).click();
  await win
    .getByText("Route guest traffic to the internet (Wisp uplink)", { exact: true })
    .waitFor();
  const provider = win.locator('select:has(option[value="custom"])');
  if (await provider.count()) {
    await provider.selectOption("custom");
  } else {
    await win.getByRole("button", { name: "Mercury (demo)", exact: true }).click();
    await page.getByRole("menu").getByText("Custom relay", { exact: true }).click();
  }
  await win.getByPlaceholder("wss://relay.example.com/").waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-internet.png` });

  await win.getByRole("button", { name: "Cancel", exact: true }).click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS TCP/IP tabs, provider controls, clipboard command, data views, and cancel lifecycle",
  );
  for (const name of ["general", "lan", "services", "services-columns", "internet"]) {
    console.log(`SHOT ${out}/pc-950-network-${name}.png`);
  }
} finally {
  await browser.close();
}
