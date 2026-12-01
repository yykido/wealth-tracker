import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { type Data, euro, today } from "../../domain/model";
import { makeBackup } from "../../domain/backup";
import { type ConflictChoice, importConflicts } from "../../domain/payments";
import {
  type CsvRow,
  type CsvTreatment,
  parseCsvFiles,
  csvPaymentRows,
  csvDuplicateIds,
  csvRowProblems,
  applyCsvImport,
} from "../../domain/csv";

export default function CsvImport({
  data,
  busy,
  onClose,
  onSave,
}: {
  data: Data;
  busy: boolean;
  onClose: () => void;
  onSave: (next: Data) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    alive = useRef(true);
  const [backedUp, setBackedUp] = useState(false),
    [reading, setReading] = useState(false);
  const [rows, setRows] = useState<CsvRow[]>([]),
    [error, setError] = useState("");
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  useEffect(() => {
    alive.current = true;
    const node = dialog.current;
    node?.showModal();
    return () => {
      alive.current = false;
      node?.close();
    };
  }, []);
  const locked = busy || reading;
  const duplicates = csvDuplicateIds(rows, data),
    selected = rows.filter((r) => r.selected);
  const conflicts = importConflicts(csvPaymentRows(rows), data);
  let problem = "";
  try {
    if (rows.length) applyCsvImport(data, rows, choices);
  } catch (e) {
    problem = (e as Error).message;
  }
  const update = (id: string, change: Partial<CsvRow>) =>
    setRows((current) =>
      current.map((r) => (r.id === id ? { ...r, ...change } : r)),
    );
  const backup = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(makeBackup(data), null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `wealth-tracker-backup-${today()}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setBackedUp(true);
  };
  const load = async (files: File[]) => {
    setReading(true);
    setError("");
    setRows([]);
    setChoices({});
    try {
      if (
        files.length > 10 ||
        files.reduce((sum, f) => sum + f.size, 0) > 5 * 1024 * 1024
      )
        throw new Error("Choose up to 10 CSV files totaling less than 5 MB.");
      const inputs = [];
      for (const file of files) {
        const buffer = await file.arrayBuffer();
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        } catch {
          text = new TextDecoder("windows-1252").decode(buffer);
        }
        inputs.push({ name: file.name, text });
      }
      const parsed = await parseCsvFiles(inputs),
        flagged = csvDuplicateIds(parsed, data);
      if (alive.current)
        setRows(
          parsed.map((r) => ({
            ...r,
            selected: r.selected && !flagged.has(r.id),
          })),
        );
    } catch (e) {
      if (alive.current)
        setError(e instanceof Error ? e.message : "Could not read CSV files.");
    } finally {
      if (alive.current) setReading(false);
    }
  };
  const save = async () => {
    setError("");
    try {
      await onSave(applyCsvImport(data, rows, choices));
      onClose();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Import failed. No records were saved.",
      );
    }
  };
  return (
    <dialog
      ref={dialog}
      className="import-dialog csv-dialog"
      aria-labelledby="csv-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onClose();
      }}
    >
      <div className="import-shell">
        <div className="section-top">
          <div>
            <p className="eyebrow">Monthly records</p>
            <h2 id="csv-title">Import CSV</h2>
          </div>
          <button
            className="icon-btn"
            aria-label="Close CSV import"
            disabled={locked}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>
        <p className="modal-copy">
          Add records to your shared household. Existing records stay in place.
          Files are read on this device; only confirmed records are saved.
        </p>
        <details className="csv-source-controls" open={!rows.length}>
          <summary>Backup & CSV files</summary>
          <section className="csv-step">
            <h3>1. Back up your current data (optional)</h3>
            <p className="small muted">
              You can download a recovery copy before importing, or continue
              directly to choosing CSV files. Keep backups somewhere private.
            </p>
            <button
              className="btn secondary"
              disabled={locked}
              onClick={backup}
            >
              <Download size={16} />
              Download backup (optional)
            </button>
            {backedUp && (
              <p className="small" role="status">
                Backup download started. Check that you have saved the file.
              </p>
            )}
          </section>
          <section className="csv-step">
            <h3>2. Choose CSV files</h3>
            <p className="small muted">
              German card activity and Trade Republic transaction exports · up
              to 10 files, 500 records, 5 MB total. Dates in card exports use
              day/month/year.
            </p>
            <label className="csv-file-label">
              CSV files
              <input
                aria-label="CSV files"
                type="file"
                accept=".csv,text/csv"
                multiple
                disabled={locked}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  if (files.length) void load(files);
                }}
              />
            </label>
            {reading && <p role="status">Reading CSV files…</p>}
          </section>
        </details>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {rows.length > 0 && (
          <section className="import-review">
            <div className="section-top">
              <div>
                <h3>3. Review {rows.length} records</h3>
                <p className="small muted">
                  {selected.length} selected ·{" "}
                  {rows.filter((r) => r.treatment === "exclude").length}{" "}
                  excluded · {duplicates.size} possible duplicates
                </p>
              </div>
              <button
                className="btn secondary"
                disabled={locked}
                onClick={() =>
                  setRows((current) =>
                    current.map((r) => ({
                      ...r,
                      selected:
                        ["expense", "refund"].includes(r.treatment) &&
                        !duplicates.has(r.id) &&
                        !csvRowProblems(r, data).length,
                    })),
                  )
                }
              >
                Select expenses and refunds
              </button>
            </div>
            <p className="small muted">
              Transfers, trades, rewards and statement repayments start
              excluded. Contributions record money entering the tracked
              household; use Accounts for transfers between tracked accounts.
              Imports never change asset balances. Refunds reduce spending in
              their category in the refund month; other incoming money does not.
              Review category suggestions.
            </p>
            <datalist id="csv-categories">
              {data.categories.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
            <div className="table-wrap csv-table">
              <table>
                <thead>
                  <tr>
                    <th>Save</th>
                    <th>Date & source</th>
                    <th>Description (optional)</th>
                    <th>Amount (€)</th>
                    <th>Treatment</th>
                    <th>Category / account</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, index) => {
                    const issues = csvRowProblems(r, data);
                    return (
                      <tr key={r.id}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select CSV record ${index + 1}`}
                            checked={r.selected}
                            disabled={locked || r.treatment === "exclude"}
                            onChange={(e) =>
                              update(r.id, { selected: e.target.checked })
                            }
                          />
                        </td>
                        <td>
                          <input
                            type="date"
                            aria-label={`CSV date ${index + 1}`}
                            value={r.date}
                            disabled={locked}
                            onChange={(e) =>
                              update(r.id, { date: e.target.value })
                            }
                          />
                          <span className="small muted csv-source">
                            {r.source}
                          </span>
                        </td>
                        <td>
                          <input
                            aria-label={`CSV description ${index + 1}`}
                            value={r.description}
                            maxLength={250}
                            disabled={locked}
                            onChange={(e) =>
                              update(r.id, { description: e.target.value })
                            }
                          />
                          {r.note && <p className="small muted">{r.note}</p>}
                          {r.selected && issues.length > 0 && (
                            <p className="error small">{issues.join(" ")}</p>
                          )}
                          {duplicates.has(r.id) && (
                            <label className="duplicate-check">
                              <strong>Possible duplicate</strong>
                              <span className="small muted">
                                Leave unchecked unless this is a separate
                                transaction.
                              </span>
                              <input
                                type="checkbox"
                                aria-label={`Confirm CSV duplicate ${index + 1}`}
                                disabled={locked}
                                checked={r.allowDuplicate}
                                onChange={(e) =>
                                  update(r.id, {
                                    allowDuplicate: e.target.checked,
                                  })
                                }
                              />
                              Confirm separate transaction
                            </label>
                          )}
                        </td>
                        <td>
                          <input
                            aria-label={`CSV amount ${index + 1}`}
                            inputMode="decimal"
                            value={r.amount}
                            disabled={locked}
                            onChange={(e) =>
                              update(r.id, { amount: e.target.value })
                            }
                          />
                        </td>
                        <td>
                          <select
                            aria-label={`CSV treatment ${index + 1}`}
                            value={r.treatment}
                            disabled={locked}
                            onChange={(e) => {
                              const treatment = e.target.value as CsvTreatment;
                              update(r.id, {
                                treatment,
                                selected: treatment !== "exclude",
                                allowDuplicate: false,
                              });
                            }}
                          >
                            <option value="expense">Expense</option>
                            <option value="refund">Refund</option>
                            <option value="income">Incoming money</option>
                            <option value="contribution">Contribution</option>
                            <option value="exclude">Exclude</option>
                          </select>
                        </td>
                        <td>
                          {r.treatment === "contribution" ? (
                            <select
                              aria-label={`CSV account ${index + 1}`}
                              disabled={locked}
                              value={r.accountId}
                              onChange={(e) =>
                                update(r.id, { accountId: e.target.value })
                              }
                            >
                              <option value="">Choose receiving account</option>
                              {data.accounts.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              aria-label={`CSV category ${index + 1}`}
                              list="csv-categories"
                              value={r.category}
                              maxLength={60}
                              disabled={locked || r.treatment === "exclude"}
                              onChange={(e) =>
                                update(r.id, { category: e.target.value })
                              }
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {conflicts.length > 0 && (
              <div className="import-conflicts">
                <h3>Review overlapping monthly totals</h3>
                <p className="small muted">
                  Keep the manual total, or explicitly replace it with the net
                  sum of all saved expenses and refunds. A partial import may
                  not cover the full month.
                </p>
                {conflicts.map((c) => (
                  <fieldset key={c.key}>
                    <legend>
                      {c.month} · {c.category}
                    </legend>
                    <label>
                      <input
                        type="radio"
                        name={`csv-${c.key}`}
                        disabled={locked}
                        checked={choices[c.key] === "keep-manual"}
                        onChange={() =>
                          setChoices({ ...choices, [c.key]: "keep-manual" })
                        }
                      />
                      Keep manual total ({euro(c.manualAmount, 2)})
                    </label>
                    <label>
                      <input
                        type="radio"
                        name={`csv-${c.key}`}
                        disabled={locked}
                        checked={choices[c.key] === "use-payments"}
                        onChange={() =>
                          setChoices({ ...choices, [c.key]: "use-payments" })
                        }
                      />
                      Use expenses minus refunds ({euro(c.paymentAmount, 2)})
                    </label>
                  </fieldset>
                ))}
              </div>
            )}
          </section>
        )}
        <div className="import-actions">
          <div>
            <p className="small muted">
              Confirmed records will be visible to every invited household
              member.
            </p>
            {rows.length > 0 && problem && (
              <p className="small" role="status">
                {problem}
              </p>
            )}
          </div>
          <button className="btn secondary" disabled={locked} onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn"
            disabled={locked || !selected.length || !!problem}
            onClick={() => void save()}
          >
            Import {selected.length} selected{" "}
            {selected.length === 1 ? "record" : "records"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
