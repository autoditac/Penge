/** Imports: guided wizard over the staged import-sessions API (#207/#208).
 *
 * Flow: upload (drop zone or picker) → review staged rows (badges, inline
 * edits, exclusions) → commit → summary; plus an import-history list with
 * resume for staged sessions. In demo mode the flow runs against the
 * deterministic in-memory store in `demo/importsStore.ts`.
 */

import { useReducer, useState } from "react";
import { Link } from "react-router";
import Button from "@mui/material/Button";
import Box from "@mui/material/Box";

import {
  useCommitImport,
  useDiscardImport,
  useImportSession,
  useImportSessions,
  useImportSuggestions,
  usePatchImportRow,
  useUploadImport,
} from "../api/queries";
import type { ImportRow, ImportSessionWithRows, MappingSuggestion } from "../api/schemas";
import { useNotify } from "../components/Notifications";
import { MetaRefreshButton } from "../components/MetaRefreshButton";
import {
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  Pill,
  TableScroll,
} from "../components/primitives";
import type { Tone } from "../components/primitives";
import { PengeApiError } from "../errors";
import { initialWizardState, wizardReducer } from "../imports/machine";
import type { WizardEvent, WizardState } from "../imports/machine";
import {
  confidenceLabel,
  filterAtOrAboveConfidence,
  groupSuggestionsByRow,
  mergeMappings,
  pendingSuggestions,
} from "../imports/suggestions";
import {
  applyEdits,
  canCommit,
  editableFields,
  formatTimestamp,
  rowBadge,
  rowSummary,
  SOURCE_LABELS,
  shortSha,
  sourceLabel,
} from "../imports/transforms";

const SOURCE_OPTIONS = Object.entries(SOURCE_LABELS);

export function ImportsPage(): React.JSX.Element {
  const [wizard, dispatch] = useReducer(wizardReducer, initialWizardState);

  return (
    <>
      <PageHeader
        title="Imports"
        description="Upload a statement export, review every staged row, fix or exclude what does not belong, and only then commit. Nothing is written to the warehouse before the confirm step."
      />
      <WizardSteps state={wizard} />
      {wizard.step === "upload" && <UploadPanel state={wizard} dispatch={dispatch} />}
      {wizard.step === "review" && (
        <ReviewPanel sessionId={wizard.sessionId} state={wizard} dispatch={dispatch} />
      )}
      {wizard.step === "done" && <DonePanel state={wizard} dispatch={dispatch} />}
      <HistoryPanel
        dispatch={dispatch}
        activeSessionId={wizard.step === "review" ? wizard.sessionId : null}
      />
    </>
  );
}

/* ---- step indicator ---- */

const STEP_ORDER = ["upload", "review", "done"] as const;
const STEP_TITLES: Record<(typeof STEP_ORDER)[number], string> = {
  upload: "1 · Upload",
  review: "2 · Review",
  done: "3 · Done",
};

function WizardSteps({ state }: { readonly state: WizardState }): React.JSX.Element {
  const activeIndex = STEP_ORDER.indexOf(state.step);
  return (
    <nav className="wizardSteps" aria-label="Import wizard progress">
      {STEP_ORDER.map((step, index) => (
        <span
          key={step}
          className={
            index === activeIndex
              ? "wizardStep wizardStepActive"
              : index < activeIndex
                ? "wizardStep wizardStepDone"
                : "wizardStep"
          }
          aria-current={index === activeIndex ? "step" : undefined}
        >
          {STEP_TITLES[step]}
        </span>
      ))}
    </nav>
  );
}

/* ---- step 1: upload ---- */

type StepProps = {
  readonly state: WizardState;
  readonly dispatch: React.Dispatch<WizardEvent>;
};

function UploadPanel({ state, dispatch }: StepProps): React.JSX.Element {
  const upload = useUploadImport();
  const [source, setSource] = useState("");
  const [entityName, setEntityName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const busy = state.step === "upload" && state.busy;

  const startUpload = (file: File): void => {
    dispatch({ type: "UPLOAD_STARTED" });
    upload.mutate(
      { file, options: { source: source || undefined, entityName: entityName || undefined } },
      {
        onSuccess: (session) => {
          dispatch({ type: "UPLOAD_SUCCEEDED", sessionId: session.id });
        },
        onError: (error) => {
          dispatch({ type: "UPLOAD_FAILED", message: error.message });
        },
      },
    );
  };

  const onFileChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file !== undefined && !busy) {
      startUpload(file);
    }
    event.target.value = "";
  };

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (file !== undefined && !busy) {
      startUpload(file);
    }
  };

  return (
    <Panel
      eyebrow="Step 1"
      title="Upload a statement export"
      actions={<Pill>staged, not written</Pill>}
    >
      <div className="wizardControls">
        <label className="fieldLabel" htmlFor="import-source">
          Source (auto-detected when left blank)
          <select
            id="import-source"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
            }}
          >
            <option value="">Auto-detect</option>
            {SOURCE_OPTIONS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="fieldLabel" htmlFor="import-entity">
          Entity name (required for Growney/PFA commits)
          <input
            id="import-entity"
            type="text"
            value={entityName}
            placeholder="e.g. Person A"
            onChange={(event) => {
              setEntityName(event.target.value);
            }}
          />
        </label>
      </div>
      <label
        className={dragOver ? "dropZone dropZoneActive" : "dropZone"}
        htmlFor="import-file"
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => {
          setDragOver(false);
        }}
        onDrop={onDrop}
      >
        <strong>{busy ? "Uploading…" : "Drop a file here or browse"}</strong>
        <span className="stateHint">
          Nordnet transactions or Depotoversigt CSV · Growney/PFA PDF · manual balances JSON — max
          25 MiB
        </span>
        <input
          id="import-file"
          type="file"
          accept=".csv,.pdf,.json"
          onChange={onFileChange}
          disabled={busy}
        />
      </label>
      {state.step === "upload" && state.error !== null && (
        <div className="stateBox stateError" role="alert">
          <strong>Upload failed</strong>
          <p className="stateDetail">{state.error}</p>
        </div>
      )}
    </Panel>
  );
}

/* ---- step 2: review ---- */

type ReviewPanelProps = StepProps & {
  readonly sessionId: string;
};

function ReviewPanel({ sessionId, state, dispatch }: ReviewPanelProps): React.JSX.Element {
  const sessionQuery = useImportSession(sessionId);
  const commit = useCommitImport();
  const discard = useDiscardImport();
  const suggest = useImportSuggestions();
  const bulkPatch = usePatchImportRow();
  const notify = useNotify();
  const [entityName, setEntityName] = useState("");
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [threshold, setThreshold] = useState(0.8);

  if (sessionQuery.isPending) {
    return (
      <Panel title="Staged session">
        <LoadingState label="staged session" />
      </Panel>
    );
  }
  if (sessionQuery.isError) {
    return (
      <Panel title="Staged session">
        <ErrorState label="staged session" error={sessionQuery.error} />
      </Panel>
    );
  }

  const session = sessionQuery.data;
  const holdingsSession = session.source === "nordnet_holdings";
  const pfaKind = session.source === "pfa" ? session.rows[0]?.kind : undefined;
  const pfaPortal = pfaKind === "product" || pfaKind === "policy_summary";
  const committing = state.step === "review" && state.busy;
  const discarding = discard.isPending;
  const busy = committing || discarding;
  const needsEntityName =
    (session.source === "growney" || session.source === "pfa") &&
    typeof session.params["entity_name"] !== "string";
  const committable =
    canCommit(session.rows, holdingsSession) && !(needsEntityName && entityName === "");

  const suggestionKey = (s: MappingSuggestion): string => `${s.row_id}:${s.field}`;
  const rowsById = new Map(session.rows.map((row) => [row.id, row]));
  const visibleSuggestions = (suggest.data?.suggestions ?? []).filter((s) => {
    if (dismissed.has(suggestionKey(s))) {
      return false;
    }
    const row = rowsById.get(s.row_id);
    return row !== undefined && pendingSuggestions(row, [s]).length > 0;
  });
  const suggestionsByRow = groupSuggestionsByRow(visibleSuggestions);
  const suggestedBy = suggest.data?.suggested_by ?? "suggest_import_mapping";
  const suggestionsUnavailable =
    suggest.isError && suggest.error instanceof PengeApiError && suggest.error.status === 503;

  const acceptSuggestions = (row: ImportRow, accepted: readonly MappingSuggestion[]): void => {
    bulkPatch.mutate({
      sessionId,
      rowId: row.id,
      patch: { mappings: mergeMappings(row.mappings, accepted), suggestedBy },
    });
  };

  const rejectSuggestion = (s: MappingSuggestion): void => {
    setDismissed((prev) => new Set([...prev, suggestionKey(s)]));
  };

  const bulkAccept = (): void => {
    const confident = filterAtOrAboveConfidence(visibleSuggestions, threshold);
    for (const [rowId, group] of groupSuggestionsByRow(confident)) {
      const row = rowsById.get(rowId);
      if (row !== undefined) {
        acceptSuggestions(row, group);
      }
    }
  };

  const onCommit = (): void => {
    dispatch({ type: "COMMIT_STARTED" });
    commit.mutate(
      { sessionId, options: { entityName: entityName || undefined } },
      {
        onSuccess: (response) => {
          dispatch({ type: "COMMIT_SUCCEEDED", counts: response.counts });
          notify(
            response.counts.pfa_summaries > 0
              ? "Saved the PFA policy summary. Holdings and transactions are unchanged."
              : `Committed ${String(response.counts.transactions)} transactions and ${String(response.counts.holding_snapshots)} holding snapshots.`,
            "success",
          );
        },
        onError: (error) => {
          dispatch({ type: "COMMIT_FAILED", message: error.message });
          notify(error.message, "error");
        },
      },
    );
  };

  const onDiscard = (): void => {
    discard.mutate(sessionId, {
      onSuccess: () => {
        dispatch({ type: "DISCARD_SUCCEEDED" });
        notify("Import session discarded.", "info");
      },
      onError: (error) => {
        dispatch({ type: "COMMIT_FAILED", message: error.message });
        notify(error.message, "error");
      },
    });
  };

  return (
    <Panel
      eyebrow={`Step 2 · ${sourceLabel(session.source)}`}
      title={session.original_filename}
      actions={
        <Pill>
          <span className="mono" title={session.content_sha256}>
            sha256 {shortSha(session.content_sha256)}
          </span>
        </Pill>
      }
    >
      <RowCountsBar session={session} />
      {holdingsSession && session.rows.length === 0 && (
        <p className="supporting">
          No securities in this export. Committing it will close out the account's previously held
          securities as of the snapshot date; cash stays unchanged.
        </p>
      )}
      {holdingsSession && (
        <p className="supporting">
          Nordnet account {String(session.params["account_number"] ?? "unknown")} · snapshot{" "}
          {String(session.params["as_of"] ?? "unknown")}. This file replaces the account's
          securities snapshot for that date; cash still comes from transaction imports. If a holding
          cannot be matched to an existing ISIN, import its transactions first.
        </p>
      )}
      {pfaPortal && (
        <p className="supporting">
          {pfaKind === "product" ? "Product balances" : "Policy summary"} as of{" "}
          {String(session.params["as_of"])}.
        </p>
      )}
      {session.status === "staged" && !holdingsSession && !pfaPortal && (
        <div className="suggestionControls">
          <button
            type="button"
            className="buttonGhost"
            onClick={() => {
              suggest.mutate(sessionId);
            }}
            disabled={busy || suggest.isPending}
          >
            {suggest.isPending ? "Asking MCP…" : "Suggest mappings (AI)"}
          </button>
          {suggest.isSuccess && visibleSuggestions.length > 0 && (
            <>
              <label className="fieldLabel" htmlFor="suggestion-threshold">
                Accept at ≥ {confidenceLabel(threshold)}
                <input
                  id="suggestion-threshold"
                  type="range"
                  min="0.5"
                  max="1"
                  step="0.05"
                  value={threshold}
                  onChange={(event) => {
                    setThreshold(Number(event.target.value));
                  }}
                />
              </label>
              <button
                type="button"
                className="buttonGhost"
                onClick={bulkAccept}
                disabled={
                  bulkPatch.isPending ||
                  filterAtOrAboveConfidence(visibleSuggestions, threshold).length === 0
                }
              >
                Accept {filterAtOrAboveConfidence(visibleSuggestions, threshold).length} confident
              </button>
            </>
          )}
          {suggest.isSuccess && visibleSuggestions.length === 0 && (
            <span className="supporting">No open suggestions — all reviewed or applied.</span>
          )}
          {suggestionsUnavailable && (
            <span className="supporting">
              AI suggestions are not configured on this server — review rows manually.
            </span>
          )}
          {suggest.isError && !suggestionsUnavailable && (
            <span className="supporting" role="alert">
              Suggestion call failed: {suggest.error.message}
            </span>
          )}
        </div>
      )}
      <RowsTable
        session={session}
        suggestionsByRow={suggestionsByRow}
        onAcceptSuggestions={acceptSuggestions}
        onRejectSuggestion={rejectSuggestion}
      />
      {state.step === "review" && state.error !== null && (
        <div className="stateBox stateError" role="alert">
          <strong>Action failed</strong>
          <p className="stateDetail">{state.error}</p>
        </div>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.25, alignItems: "flex-end", mt: 2 }}>
        {needsEntityName && (
          <label className="fieldLabel" htmlFor="commit-entity">
            Entity name
            <input
              id="commit-entity"
              type="text"
              value={entityName}
              placeholder="e.g. Person A"
              onChange={(event) => {
                setEntityName(event.target.value);
              }}
            />
          </label>
        )}
        <Button
          variant="contained"
          onClick={onCommit}
          disabled={busy || !committable}
          sx={{ minHeight: 44 }}
        >
          {committing
            ? "Committing…"
            : pfaKind === "policy_summary"
              ? "Save policy summary"
              : `Commit ${String(session.row_counts.total - session.row_counts.excluded)} rows`}
        </Button>
        <Button variant="outlined" onClick={onDiscard} disabled={busy} sx={{ minHeight: 44 }}>
          {discarding ? "Discarding…" : "Discard session"}
        </Button>
        <Button
          variant="text"
          onClick={() => {
            dispatch({ type: "RESET" });
          }}
          disabled={busy}
          sx={{ minHeight: 44 }}
        >
          Back to upload
        </Button>
      </Box>
      {!committable && (
        <p className="supporting">
          {session.rows.length > 0 && session.rows.every((row) => row.excluded)
            ? holdingsSession
              ? "At least one position must remain included. A genuinely empty export can close out all securities."
              : "At least one row must remain included."
            : "Fix or exclude the error rows before committing."}
        </p>
      )}
    </Panel>
  );
}

function RowCountsBar({ session }: { readonly session: ImportSessionWithRows }): React.JSX.Element {
  const counts = session.row_counts;
  return (
    <div className="rowCounts" aria-label="Row validation summary">
      <span className="badge tone-good">{counts.ok} ok</span>
      <span className="badge tone-watch">{counts.warning} duplicates</span>
      <span className="badge tone-critical">{counts.error} errors</span>
      <span className="badge tone-info">{counts.excluded} excluded</span>
    </div>
  );
}

type RowsTableProps = {
  readonly session: ImportSessionWithRows;
  readonly suggestionsByRow: ReadonlyMap<string, readonly MappingSuggestion[]>;
  readonly onAcceptSuggestions: (row: ImportRow, accepted: readonly MappingSuggestion[]) => void;
  readonly onRejectSuggestion: (suggestion: MappingSuggestion) => void;
};

function RowsTable({
  session,
  suggestionsByRow,
  onAcceptSuggestions,
  onRejectSuggestion,
}: RowsTableProps): React.JSX.Element {
  const [editingRowId, setEditingRowId] = useState<string | null>(null);

  return (
    <TableScroll>
      <table className="dataTable">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Kind</th>
            <th scope="col">Status</th>
            <th scope="col">Summary</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {session.rows.map((row) => (
            <RowEntry
              key={row.id}
              sessionId={session.id}
              row={row}
              sessionStaged={session.status === "staged"}
              editing={editingRowId === row.id}
              onEditToggle={(open) => {
                setEditingRowId(open ? row.id : null);
              }}
              suggestions={suggestionsByRow.get(row.id) ?? []}
              onAcceptSuggestions={onAcceptSuggestions}
              onRejectSuggestion={onRejectSuggestion}
            />
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

type RowEntryProps = {
  readonly sessionId: string;
  readonly row: ImportRow;
  readonly sessionStaged: boolean;
  readonly editing: boolean;
  readonly onEditToggle: (open: boolean) => void;
  readonly suggestions: readonly MappingSuggestion[];
  readonly onAcceptSuggestions: (row: ImportRow, accepted: readonly MappingSuggestion[]) => void;
  readonly onRejectSuggestion: (suggestion: MappingSuggestion) => void;
};

function RowEntry({
  sessionId,
  row,
  sessionStaged,
  editing,
  onEditToggle,
  suggestions,
  onAcceptSuggestions,
  onRejectSuggestion,
}: RowEntryProps): React.JSX.Element {
  const patch = usePatchImportRow();
  const badge = rowBadge(row);
  const mappingEntries = Object.entries(row.mappings);

  const toggleExcluded = (): void => {
    patch.mutate({ sessionId, rowId: row.id, patch: { excluded: !row.excluded } });
  };

  return (
    <>
      <tr className={row.excluded ? "rowExcluded" : undefined}>
        <td className="num">{row.row_index}</td>
        <td>{row.kind === "policy_summary" ? "Policy summary" : row.kind}</td>
        <td>
          <span className={`badge tone-${badge.tone}`}>{badge.label}</span>
          {row.edited && <span className="badge tone-info">edited</span>}
          {row.suggested_by !== null && (
            <span className="badge tone-info" title={`mapped via ${row.suggested_by}`}>
              AI mapped
            </span>
          )}
        </td>
        <td className="rowSummary">
          {rowSummary(row)}
          {mappingEntries.length > 0 && (
            <span className="rowMappings">
              {" "}
              → {mappingEntries.map(([field, value]) => `${field}: ${value}`).join(" · ")}
            </span>
          )}
        </td>
        <td className="rowActions">
          {sessionStaged && (
            <>
              <button
                type="button"
                className="buttonGhost"
                onClick={() => {
                  onEditToggle(!editing);
                }}
                disabled={patch.isPending}
              >
                {editing ? "Close" : "Edit"}
              </button>
              <button
                type="button"
                className="buttonGhost"
                onClick={toggleExcluded}
                disabled={patch.isPending}
              >
                {row.excluded ? "Include" : "Exclude"}
              </button>
            </>
          )}
        </td>
      </tr>
      {sessionStaged && suggestions.length > 0 && (
        <tr className="suggestionRow">
          <td colSpan={5}>
            <div className="suggestionChips" aria-label={`Suggestions for row ${row.row_index}`}>
              {suggestions.map((suggestion) => (
                <span key={`${suggestion.row_id}:${suggestion.field}`} className="suggestionChip">
                  <span className="suggestionChipLabel" title={suggestion.reason}>
                    {suggestion.field}: {suggestion.value} ·{" "}
                    {confidenceLabel(suggestion.confidence)}
                  </span>
                  <button
                    type="button"
                    className="buttonGhost"
                    onClick={() => {
                      onAcceptSuggestions(row, [suggestion]);
                    }}
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    className="buttonGhost"
                    onClick={() => {
                      onRejectSuggestion(suggestion);
                    }}
                  >
                    Reject
                  </button>
                </span>
              ))}
            </div>
          </td>
        </tr>
      )}
      {editing && sessionStaged && (
        <tr>
          <td colSpan={5}>
            <RowEditor
              row={row}
              pending={patch.isPending}
              onSave={(edits) => {
                patch.mutate(
                  { sessionId, rowId: row.id, patch: { payload: applyEdits(row.payload, edits) } },
                  {
                    onSuccess: () => {
                      onEditToggle(false);
                    },
                  },
                );
              }}
              onCancel={() => {
                onEditToggle(false);
              }}
            />
          </td>
        </tr>
      )}
    </>
  );
}

type RowEditorProps = {
  readonly row: ImportRow;
  readonly pending: boolean;
  readonly onSave: (edits: Record<string, string>) => void;
  readonly onCancel: () => void;
};

function RowEditor({ row, pending, onSave, onCancel }: RowEditorProps): React.JSX.Element {
  const fields = editableFields(row.payload);
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((field) => [field.key, field.value])),
  );

  return (
    <form
      className="rowEditor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(draft);
      }}
    >
      {fields.map((field) => (
        <label key={field.key} className="fieldLabel" htmlFor={`edit-${row.id}-${field.key}`}>
          {field.key}
          <input
            id={`edit-${row.id}-${field.key}`}
            type="text"
            value={draft[field.key] ?? ""}
            onChange={(event) => {
              setDraft((prev) => ({ ...prev, [field.key]: event.target.value }));
            }}
          />
        </label>
      ))}
      <div className="wizardActions">
        <button type="submit" className="buttonPrimary" disabled={pending}>
          {pending ? "Saving…" : "Save row"}
        </button>
        <button type="button" className="buttonGhost" onClick={onCancel} disabled={pending}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/* ---- step 3: done ---- */

function DonePanel({ state, dispatch }: StepProps): React.JSX.Element {
  if (state.step !== "done") {
    return <></>;
  }
  const counts = state.counts;
  const importAnother = (
    <Button variant="contained" onClick={() => dispatch({ type: "RESET" })} sx={{ minHeight: 44 }}>
      Import another file
    </Button>
  );
  if (counts.pfa_summaries > 0) {
    return (
      <Panel title="PFA policy summary saved">
        <p className="supporting">
          These year-to-date figures are for reference only. To update your pension balances, import
          the Opsparingsoversigt showing savings by product.
        </p>
        {importAnother}
      </Panel>
    );
  }
  return (
    <Panel
      eyebrow="Step 3"
      title="Import committed"
      actions={<Pill>written via connector loaders</Pill>}
    >
      <div className="rowCounts">
        <span className="badge tone-good">{counts.transactions} transactions</span>
        <span className="badge tone-good">{counts.holding_snapshots} holding snapshots</span>
        <span className="badge tone-info">{counts.accounts} accounts</span>
        <span className="badge tone-info">{counts.entities} entities</span>
        <span className="badge tone-info">{counts.instruments} instruments</span>
      </div>
      <p className="supporting">
        Refresh analytics to update the dashboards, then check the affected accounts on the{" "}
        <Link to="/">overview</Link>.
      </p>
      <Box sx={{ mt: 2 }}>
        <MetaRefreshButton />
        {importAnother}
      </Box>
    </Panel>
  );
}

/* ---- history ---- */

type HistoryPanelProps = {
  readonly dispatch: React.Dispatch<WizardEvent>;
  readonly activeSessionId: string | null;
};

function HistoryPanel({ dispatch, activeSessionId }: HistoryPanelProps): React.JSX.Element {
  const sessions = useImportSessions();

  return (
    <Panel
      eyebrow="History"
      title="Past import sessions"
      actions={<Pill>{sessions.data?.total ?? 0} sessions</Pill>}
    >
      {sessions.isPending && <LoadingState label="import history" />}
      {sessions.isError && <ErrorState label="import history" error={sessions.error} />}
      {sessions.data !== undefined && sessions.data.sessions.length === 0 && (
        <p className="supporting">No imports yet — upload the first statement above.</p>
      )}
      {sessions.data !== undefined && sessions.data.sessions.length > 0 && (
        <TableScroll>
          <table className="dataTable">
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Source</th>
                <th scope="col">Status</th>
                <th scope="col">Rows</th>
                <th scope="col">Created</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sessions.data.sessions.map((session) => (
                <tr key={session.id}>
                  <td className="rowSummary">{session.original_filename}</td>
                  <td>{sourceLabel(session.source)}</td>
                  <td>
                    <span className={`badge tone-${statusTone(session.status)}`}>
                      {session.status}
                    </span>
                  </td>
                  <td className="num">
                    {session.row_counts.ok}/{session.row_counts.total} ok
                    {session.row_counts.error > 0 &&
                      ` · ${String(session.row_counts.error)} errors`}
                  </td>
                  <td>{formatTimestamp(session.created_at)}</td>
                  <td className="rowActions">
                    {session.status === "staged" && session.id !== activeSessionId && (
                      <button
                        type="button"
                        className="buttonGhost"
                        onClick={() => {
                          dispatch({ type: "RESUME_SESSION", sessionId: session.id });
                        }}
                      >
                        Resume
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Panel>
  );
}

function statusTone(status: string): Tone {
  switch (status) {
    case "staged":
      return "watch";
    case "committed":
      return "good";
    case "discarded":
      return "info";
    case "expired":
      return "critical";
    default:
      return "info";
  }
}
