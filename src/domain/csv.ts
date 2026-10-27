import { type Data, moneyText, uid, validDate } from "./model";
import {
  type ReviewRow,
  type ConflictChoice,
  applyPaymentImport,
  duplicateIds,
  rowProblems,
  suggestCategory,
} from "./payments";

export type CsvTreatment =
  "expense" | "refund" | "income" | "contribution" | "exclude";
export type CsvRow = ReviewRow & {
  treatment: CsvTreatment;
  source: string;
  accountId: string;
};
export type CsvFile = { name: string; text: string };
const MAX_ROWS = 500;

// RFC 4180 quoting, including embedded separators, escaped quotes and newlines.
export function csvRecords(raw: string): string[][] {
  if (new TextEncoder().encode(raw).length > 5 * 1024 * 1024)
    throw new Error("CSV files must total less than 5 MB.");
  const text = raw.replace(/^\uFEFF/, "");
  const delimiter = text
    .slice(0, text.search(/[\r\n]/) < 0 ? text.length : text.search(/[\r\n]/))
    .includes(";")
    ? ";"
    : ",";
  const records: string[][] = [];
  let record: string[] = [],
    field = "",
    quoted = false,
    endedQuote = false;
  const endField = () => {
    record.push(field);
    field = "";
    endedQuote = false;
  };
  const endRecord = () => {
    endField();
    if (record.some((x) => x.trim())) records.push(record);
    record = [];
    if (records.length > MAX_ROWS + 1)
      throw new Error("Review up to 500 CSV records per import.");
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          endedQuote = true;
        }
      } else field += char;
    } else if (char === delimiter) endField();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else if (char === '"' && !field && !endedQuote) quoted = true;
    else {
      if (endedQuote || char === '"')
        throw new Error(
          "Malformed CSV quoting. Export the original CSV again.",
        );
      field += char;
    }
  }
  if (quoted) throw new Error("CSV contains an unfinished quoted field.");
  if (field || record.length || endedQuote) endRecord();
  return records;
}

const cleanDescription = (value: string) =>
  value
    .replace(/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/gi, "[account hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 250);
const hash = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
function amountCents(value: string, german: boolean): number {
  const input = value.trim();
  const pattern = german
    ? /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/
    : /^[+-]?\d+(?:\.\d+)?$/;
  if (!pattern.test(input)) throw new Error("Invalid amount format.");
  const normal = german ? input.replace(/\./g, "").replace(",", ".") : input;
  const [whole, fraction = ""] = normal.replace(/^[+-]/, "").split(".");
  if (/[1-9]/.test(fraction.slice(2)))
    throw new Error(
      "Amount has fractions of a cent; review the original record.",
    );
  const cents =
    Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents > 100_000_000_000)
    throw new Error("Amount is outside the supported range.");
  return input.startsWith("-") ? -cents : cents;
}

export async function parseCsvFiles(files: CsvFile[]): Promise<CsvRow[]> {
  if (!files.length || files.length > 10)
    throw new Error("Choose 1–10 CSV files.");
  if (
    files.reduce((n, f) => n + new TextEncoder().encode(f.text).length, 0) >
    5 * 1024 * 1024
  )
    throw new Error("CSV files must total less than 5 MB.");
  const result: CsvRow[] = [];
  for (const file of files) {
    const records = csvRecords(file.text),
      headers = records.shift()?.map((h) => h.trim()) ?? [];
    if (new Set(headers).size !== headers.length)
      throw new Error(`${file.name}: duplicate column names.`);
    const card = ["Datum", "Beschreibung", "Betrag"].every((k) =>
      headers.includes(k),
    );
    const tr = ["date", "type", "amount", "currency", "transaction_id"].every(
      (k) => headers.includes(k),
    );
    if (!card && !tr)
      throw new Error(
        `${file.name}: unrecognized CSV format. Supported: German card activity and Trade Republic transaction exports.`,
      );
    if (!records.length)
      throw new Error(`${file.name}: no transaction records.`);
    for (const [index, values] of records.entries()) {
      if (values.length !== headers.length)
        throw new Error(
          `${file.name}: record ${index + 1} has an unexpected number of columns.`,
        );
      const raw = Object.fromEntries(headers.map((h, i) => [h, values[i]]));
      const original = card
        ? raw.Beschreibung
        : raw.name || raw.description || "";
      const description = cleanDescription(original);
      let date = raw.date ?? "";
      if (card) {
        const m = raw.Datum.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        date = m ? `${m[3]}-${m[2]}-${m[1]}` : "";
      }
      let signed = 0,
        note = "";
      try {
        signed = amountCents(card ? raw.Betrag : raw.amount, card);
      } catch (e) {
        note = (e as Error).message;
      }
      let treatment: CsvTreatment = "exclude";
      if (card) {
        if (
          /ZAHLUNG.*DANK|VIELEN DANK|PAYMENT.*RECEIVED|LASTSCHRIFTEINZUG|AUSGLEICH.*LASTSCHRIFT/i.test(
            original,
          )
        )
          note ||= "Statement repayment: purchases already count as expenses.";
        else treatment = signed < 0 ? "refund" : "expense";
      } else if (raw.type === "CARD_TRANSACTION")
        treatment = signed < 0 ? "expense" : "refund";
      else if (raw.type === "BUY" || raw.type === "SELL")
        note ||=
          "Investment trade: excluded from living costs. Asset values are entered separately.";
      else if (raw.type.includes("TRANSFER"))
        note ||=
          "Transfer: excluded. Choose contribution only for money entering the tracked household; record internal transfers under Accounts.";
      else if (["REFERRAL", "BENEFITS_SAVEBACK"].includes(raw.type))
        note ||= "Reward: excluded. You may record it as incoming money.";
      else
        note ||= `Unsupported transaction type: ${raw.type}. Review before including.`;
      if (!card && raw.currency !== "EUR") {
        treatment = "exclude";
        note = "Non-EUR record: currency conversion is not supported.";
      }
      if (!signed) {
        treatment = "exclude";
        note ||= "Zero or invalid amount: excluded.";
      }
      if (!validDate(date)) {
        treatment = "exclude";
        note = "Invalid date: correct it before including.";
      }
      const identity = card
        ? `card|${raw["Konto #"] ?? ""}|${date}|${signed}|${original.trim()}`
        : `tr|${raw.transaction_id || `${date}|${raw.type}|${signed}|${original}`}`;
      result.push({
        id: uid(),
        date,
        description,
        amount: signed ? moneyText(Math.abs(signed)) : "",
        direction: treatment === "expense" ? "debit" : "credit",
        category: suggestCategory(description),
        treatment,
        selected: treatment === "expense" || treatment === "refund",
        sourceKey: await hash(identity),
        source: `${file.name} · ${card ? "Card activity" : "Trade Republic"} · record ${index + 1}`,
        accountId: "",
        allowDuplicate: false,
        note,
      });
      if (result.length > MAX_ROWS)
        throw new Error(
          "Review up to 500 CSV records per import; choose fewer files.",
        );
    }
  }
  return result;
}

export function csvPaymentRows(rows: CsvRow[]): ReviewRow[] {
  return rows
    .filter((r) => ["expense", "refund", "income"].includes(r.treatment))
    .map((r) => ({
      ...r,
      direction: r.treatment === "expense" ? "debit" : "credit",
      refund: r.treatment === "refund" ? true : undefined,
    }));
}
export function csvRowProblems(row: CsvRow, data: Data): string[] {
  if (row.treatment === "exclude") return ["Excluded records are not saved."];
  const problems = rowProblems({
    ...row,
    direction: row.treatment === "expense" ? "debit" : "credit",
    refund: row.treatment === "refund" ? true : undefined,
  });
  if (
    row.treatment === "contribution" &&
    !data.accounts.some((a) => a.id === row.accountId)
  )
    problems.push("Choose the account receiving this contribution.");
  if (row.note.startsWith("Non-EUR"))
    problems.push("Non-EUR imports are unsupported.");
  return problems;
}
export function csvDuplicateIds(rows: CsvRow[], data: Data): Set<string> {
  const ids = duplicateIds(csvPaymentRows(rows), data);
  const sourceKeys = new Set(
    [...data.payments, ...data.cashFlows].flatMap((p) =>
      p.sourceKey ? [p.sourceKey] : [],
    ),
  );
  const flows = new Set(
    data.cashFlows
      .filter((f) => f.kind === "contribution")
      .map((f) => `${f.date}|${f.amount}|${f.accountId}`),
  );
  for (const r of rows) {
    if (r.sourceKey && sourceKeys.has(r.sourceKey)) ids.add(r.id);
    const flow = `${r.date}|${r.amount.replace(",", ".")}|${r.accountId}`;
    // Compare cents without floating-point conversion of the source CSV.
    let flowKey = flow;
    try {
      flowKey = `${r.date}|${amountCents(r.amount, true)}|${r.accountId}`;
    } catch {}
    if (r.treatment === "contribution" && flows.has(flowKey)) ids.add(r.id);
    if (r.selected && r.treatment !== "exclude") {
      if (r.sourceKey) sourceKeys.add(r.sourceKey);
      if (r.treatment === "contribution") flows.add(flowKey);
    }
  }
  return ids;
}
export function applyCsvImport(
  data: Data,
  rows: CsvRow[],
  choices: Record<string, ConflictChoice>,
): Data {
  if (!rows.length || rows.length > MAX_ROWS)
    throw new Error("Review 1–500 CSV records per import.");
  const selected = rows.filter((r) => r.selected);
  if (!selected.length) throw new Error("Select at least one record.");
  const duplicates = csvDuplicateIds(rows, data);
  for (const r of selected) {
    const issues = csvRowProblems(r, data);
    if (issues.length) throw new Error(issues[0]);
    if (duplicates.has(r.id) && !r.allowDuplicate)
      throw new Error("Confirm possible duplicates or deselect them.");
  }
  const payments = csvPaymentRows(rows);
  const next = payments.some((r) => r.selected)
    ? applyPaymentImport(data, payments, choices)
    : structuredClone(data);
  for (const r of selected.filter((r) => r.treatment === "contribution"))
    next.cashFlows.push({
      id: uid(),
      date: r.date,
      amount: amountCents(r.amount, true),
      accountId: r.accountId,
      kind: "contribution",
      sourceKey: r.sourceKey,
    });
  return next;
}
