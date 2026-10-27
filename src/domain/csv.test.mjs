import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emptyData } from "./model.ts";
import {
  parseCsvFiles,
  csvRecords,
  csvPaymentRows,
  csvDuplicateIds,
  applyCsvImport,
} from "./csv.ts";
import {
  applyPaymentImport,
  importConflicts,
  monthlySpending,
} from "./payments.ts";
import { makeBackup, parseBackup, validateData } from "./backup.ts";
const card = (body) => ({
  name: "fictional-card.csv",
  text: `Datum,Beschreibung,Karteninhaber,Konto #,Betrag\n${body}`,
});
const tr = (body) => ({
  name: "fictional-tr.csv",
  text: `date,type,amount,currency,transaction_id,name\n${body}`,
});

describe("reviewed CSV imports", () => {
  it("parses quoted separators, escaped quotes, newlines, BOM and semicolons; rejects malformed files", () => {
    assert.deepEqual(
      csvRecords('\uFEFFDate;Description;Amount\r\n20;"A; B\n""C""";12\r\n'),
      [
        ["Date", "Description", "Amount"],
        ["20", 'A; B\n"C"', "12"],
      ],
    );
    assert.throws(() => csvRecords('a,b\n"unfinished'), /unfinished/);
    assert.throws(() => csvRecords('a,b\n"closed"bad,x'), /quoting/);
  });
  it("maps German debit signs and dates, excludes repayments, and nets refunds", async () => {
    const rows = await parseCsvFiles([
      card(
        '20/10/2026,REWE,FICTIONAL,0000,"42,80"\n21/10/2026,REWE,FICTIONAL,0000,"-12,80"\n22/10/2026,ZAHLUNG ERHALTEN BESTEN DANK,FICTIONAL,0000,"-30,00"',
      ),
    ]);
    assert.deepEqual(
      rows.map((r) => r.treatment),
      ["expense", "refund", "exclude"],
    );
    assert.equal(rows[0].date, "2026-10-20");
    const next = applyCsvImport(emptyData(), rows, {});
    assert.equal(next.payments.length, 2);
    assert.equal(monthlySpending(next, "2026-10")[0].amount, 3000);
    assert.equal(next.assetSnapshots.length, 0);
    assert.equal(next.cashFlows.length, 0);
    assert.ok(!JSON.stringify(next).includes("FICTIONAL"));
  });
  it("classifies TR payments, trades, transfers and rewards; strips IBANs and blocks foreign currencies", async () => {
    const rows = await parseCsvFiles([
      tr(
        "2026-10-20,CARD_TRANSACTION,-10.000000,EUR,fiction-1,REWE\n2026-10-21,CARD_TRANSACTION,2.000000,EUR,fiction-2,REWE\n2026-10-21,BUY,-2500.000000,EUR,fiction-3,ETF\n2026-10-21,TRANSFER_INBOUND,100.000000,EUR,fiction-4,Transfer\n2026-10-21,REFERRAL,10.000000,EUR,fiction-5,Reward\n2026-10-21,CARD_TRANSACTION,-5.000000,USD,fiction-6,Shop\n2026-10-21,UNKNOWN,1.000000,EUR,fiction-7,DE89370400440532013000",
      ),
    ]);
    assert.deepEqual(
      rows.map((r) => r.treatment),
      [
        "expense",
        "refund",
        "exclude",
        "exclude",
        "exclude",
        "exclude",
        "exclude",
      ],
    );
    assert.ok(!rows[6].description.includes("DE8937"));
    assert.equal(applyCsvImport(emptyData(), rows, {}).payments.length, 2);
    rows[5].treatment = "expense";
    rows[5].selected = true;
    assert.throws(() => applyCsvImport(emptyData(), rows, {}), /Non-EUR/);
  });
  it("detects existing screenshot imports, overlapping files and changed descriptions with the same TR ID", async () => {
    const file = tr(
      "2026-10-20,CARD_TRANSACTION,-42.800000,EUR,fiction-one,REWE",
    );
    const rows = await parseCsvFiles([file, file]);
    assert.ok(csvDuplicateIds(rows, emptyData()).has(rows[1].id));
    rows[1].selected = false;
    const saved = applyCsvImport(emptyData(), rows, {});
    const changed = await parseCsvFiles([
      tr(
        "2026-10-21,CARD_TRANSACTION,-42.800000,EUR,fiction-one,Edited merchant",
      ),
    ]);
    assert.ok(csvDuplicateIds(changed, saved).has(changed[0].id));
    assert.throws(() => applyCsvImport(saved, changed, {}), /duplicates/);
    const screenshot = applyPaymentImport(
      emptyData(),
      csvPaymentRows(rows).map((r) => ({ ...r, sourceKey: undefined })),
      {},
    );
    assert.ok(csvDuplicateIds(rows, screenshot).has(rows[0].id));
    changed[0].allowDuplicate = true;
    assert.equal(applyCsvImport(saved, changed, {}).payments.length, 2);
  });
  it("requires a manual-total decision for refunds and preserves unrelated records", async () => {
    const data = emptyData();
    data.categories = [{ id: "g", name: "Groceries" }];
    data.monthlyExpenses = [
      { id: "m", month: "2026-10", categoryId: "g", amount: 40000, note: "" },
    ];
    const rows = await parseCsvFiles([card('21/10/2026,REWE,X,0000,"-10,00"')]);
    const key = importConflicts(csvPaymentRows(rows), data)[0].key;
    assert.throws(() => applyCsvImport(data, rows, {}), /monthly total/);
    assert.equal(
      monthlySpending(
        applyCsvImport(data, rows, { [key]: "keep-manual" }),
        "2026-10",
      )[0].amount,
      40000,
    );
    assert.equal(
      monthlySpending(
        applyCsvImport(data, rows, { [key]: "use-payments" }),
        "2026-10",
      )[0].amount,
      -1000,
    );
    assert.equal(data.payments.length, 0);
  });
  it("adds contributions only with an explicit treatment and receiving account, with repeat detection", async () => {
    const data = emptyData();
    data.accounts = [
      { id: "broker", name: "Broker", type: "brokerage", currency: "EUR" },
    ];
    const rows = await parseCsvFiles([
      tr("2026-10-21,TRANSFER_INBOUND,2500.000000,EUR,fiction-flow,Transfer"),
    ]);
    rows[0].treatment = "contribution";
    rows[0].selected = true;
    assert.throws(() => applyCsvImport(data, rows, {}), /receiving/);
    rows[0].accountId = "broker";
    const next = applyCsvImport(data, rows, {});
    assert.equal(next.cashFlows[0].amount, 250000);
    assert.equal(next.payments.length, 0);
    assert.ok(csvDuplicateIds(rows, next).has(rows[0].id));
    const manual = structuredClone(next);
    delete manual.cashFlows[0].sourceKey;
    assert.ok(csvDuplicateIds(rows, manual).has(rows[0].id));
    assert.deepEqual(next.assetSnapshots, []);
    assert.deepEqual(parseBackup(JSON.stringify(makeBackup(next))).data, next);
  });
  it("rejects wrong columns, unsupported files and oversized batches without partial imports", async () => {
    await assert.rejects(
      parseCsvFiles([{ name: "bad", text: "a,b\n1,2" }]),
      /unrecognized/,
    );
    await assert.rejects(
      parseCsvFiles([card("20/10/2026,REWE,X,0000,10,20")]),
      /columns/,
    );
    await assert.rejects(
      parseCsvFiles([
        card(Array(501).fill("20/10/2026,REWE,X,0000,10").join("\n")),
      ]),
      /500/,
    );
    const rows = await parseCsvFiles([
      tr("2026-10-21,CARD_TRANSACTION,-1.001000,EUR,fiction-fraction,REWE"),
    ]);
    assert.equal(rows[0].selected, false);
    assert.match(rows[0].note, /fractions/);
    rows[0].treatment = "expense";
    rows[0].selected = true;
    assert.throws(() => applyCsvImport(emptyData(), rows, {}), /amount|Amount/);
  });
  it("preserves refund/source metadata through v3 backups and still restores v2", async () => {
    const rows = await parseCsvFiles([card('20/10/2026,REWE,X,0000,"-12,80"')]);
    const data = applyCsvImport(emptyData(), rows, {}),
      backup = makeBackup(data);
    assert.equal(backup.schemaVersion, 3);
    assert.deepEqual(parseBackup(JSON.stringify(backup)).data, data);
    const old = { ...makeBackup(emptyData()), schemaVersion: 2 };
    assert.deepEqual(parseBackup(JSON.stringify(old)).data, emptyData());
    const broken = structuredClone(data);
    broken.payments[0].direction = "debit";
    assert.throws(() => validateData(broken), /payment/);
    broken.payments[0].direction = "credit";
    broken.payments[0].sourceKey = "bad";
    assert.throws(() => validateData(broken), /payment/);
  });
});
