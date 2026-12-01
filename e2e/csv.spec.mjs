import { test, expect } from "./fixtures.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const nav = (page, name) =>
  page
    .getByRole("navigation", { name: "Main navigation", exact: true })
    .getByRole("button", { name, exact: true });
const file = (name, text) => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from(text),
});
const card = file(
  "fictional-card.csv",
  'Datum,Beschreibung,Karteninhaber,Konto #,Betrag\n20/10/2026,REWE,FICTIONAL,0000,"42,80"\n21/10/2026,REWE,FICTIONAL,0000,"-12,80"\n22/10/2026,ZAHLUNG ERHALTEN BESTEN DANK,FICTIONAL,0000,"-30,00"',
);
const broker = file(
  "fictional-broker.csv",
  "date,type,amount,currency,transaction_id,name\n2026-10-22,BUY,-2500.000000,EUR,fictional-buy,ETF",
);
async function openCsv(page) {
  await page.getByRole("button", { name: "Import CSV", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import CSV", exact: true });
  await expect(dialog.getByLabel("CSV files", { exact: true })).toBeEnabled();
  return dialog;
}
test("CSV preview stays local, nets refunds, preserves existing data and blocks repeat imports", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Update balances" }),
  ).toBeEnabled();
  await nav(page, "Expenses").click();
  // An earlier screenshot import must survive and be recognized as a duplicate.
  await page
    .getByRole("button", { name: "Import screenshot", exact: true })
    .first()
    .click();
  let dialog = page.getByRole("dialog", {
    name: "Import payments",
    exact: true,
  });
  await dialog.getByRole("button", { name: "Paste a payment list" }).click();
  await dialog
    .getByLabel("Payment list text")
    .fill("20.10.2026 REWE -42,80 EUR");
  await dialog.getByRole("button", { name: "Build review table" }).click();
  await dialog
    .getByRole("button", { name: "Import 1 selected payment", exact: true })
    .click();
  dialog = await openCsv(page);
  const downloads = [];
  page.on("download", (download) => downloads.push(download));
  let writes = 0;
  const track = (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/household"))
      writes++;
  };
  page.on("request", track);
  await dialog
    .getByLabel("CSV files", { exact: true })
    .setInputFiles([card, broker]);
  await expect(
    dialog.getByRole("heading", { name: "3. Review 4 records" }),
  ).toBeVisible();
  expect(writes).toBe(0);
  await expect(
    dialog.getByLabel("Select CSV record 1", { exact: true }),
  ).not.toBeChecked();
  await expect(
    dialog.getByLabel("Select CSV record 2", { exact: true }),
  ).toBeChecked();
  await expect(
    dialog.getByLabel("CSV treatment 3", { exact: true }),
  ).toHaveValue("exclude");
  await expect(
    dialog.getByLabel("CSV treatment 4", { exact: true }),
  ).toHaveValue("exclude");
  await page.screenshot({
    path: join(tmpdir(), "wealth-tracker-csv-desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  // The page and modal fit; the wide review table has its own scroll area.
  await expect
    .poll(() => page.evaluate(() => document.body.scrollWidth <= innerWidth))
    .toBe(true);
  expect(
    await dialog.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        node.scrollWidth <= node.clientWidth
      );
    }),
  ).toBe(true);
  await page.screenshot({
    path: join(tmpdir(), "wealth-tracker-csv-mobile.png"),
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Import 1 selected record", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toBe(1);
  expect(downloads).toHaveLength(0);
  await expect(page.locator("#recorded-payments")).toContainText(
    "2 records this month",
  );
  await expect(page.locator("#recorded-payments")).toContainText(
    "Refund · reduces category total",
  );
  await expect(
    page.locator(".summary-band .metric-number").first(),
  ).toContainText("30,00");
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.reload();
  await nav(page, "Expenses").click();
  await page.getByLabel("Expense month", { exact: true }).fill("2026-10");
  await expect(
    page.locator(".summary-band .metric-number").first(),
  ).toContainText("30,00");
  dialog = await openCsv(page);
  await dialog.getByLabel("CSV files", { exact: true }).setInputFiles(card);
  await expect(
    dialog.getByRole("heading", { name: "3. Review 3 records" }),
  ).toBeVisible();
  await expect(
    dialog.getByLabel("Select CSV record 1", { exact: true }),
  ).not.toBeChecked();
  await expect(
    dialog.getByLabel("Select CSV record 2", { exact: true }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole("button", { name: "Import 0 selected records" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  page.off("request", track);
  // Refund metadata must survive export / clear / restore, too.
  await nav(page, "Data & backup").click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export backup", exact: true })
    .click();
  const backup = await (await download).path();
  await page.getByRole("button", { name: "Clear all records" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Erase all records" })
    .click();
  await page.getByLabel("Select JSON backup").setInputFiles(backup);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Replace & restore" })
    .click();
  await nav(page, "Expenses").click();
  await expect(
    page.locator(".summary-band .metric-number").first(),
  ).toContainText("30,00");
});

test("CSV cancel and bad files leave shared data unchanged", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Update balances" }),
  ).toBeEnabled();
  await nav(page, "Expenses").click();
  let dialog = await openCsv(page);
  await dialog
    .getByLabel("CSV files", { exact: true })
    .setInputFiles([card, file("bad.csv", "unknown,columns\n1,2")]);
  await expect(dialog.getByRole("alert")).toContainText(
    "unrecognized CSV format",
  );
  await expect(
    dialog.getByRole("button", { name: "Import 0 selected records" }),
  ).toBeDisabled();
  await dialog.getByLabel("CSV files", { exact: true }).setInputFiles(card);
  await expect(
    dialog.getByRole("heading", { name: "3. Review 3 records" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("#recorded-payments")).toContainText(
    "0 records this month",
  );
});

test("CSV backup remains available as an optional download", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Update balances" }),
  ).toBeEnabled();
  await nav(page, "Expenses").click();
  const dialog = await openCsv(page);
  const download = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "Download backup (optional)", exact: true })
    .click();
  const backup = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  );
  expect(backup.app).toBe("wealth-tracker");
  await expect(dialog.getByRole("status")).toContainText(
    "Backup download started",
  );
  await expect(dialog.getByLabel("CSV files", { exact: true })).toBeEnabled();
});
