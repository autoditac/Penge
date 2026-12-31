/** Imports: guided wizard over the staged import-sessions API (#207/#208).
 *
 * Flow: upload (drop zone or picker) → review staged rows (badges, inline
 * edits, exclusions) → commit → summary; plus an import-history list with
 * resume for staged sessions. In demo mode the flow runs against the
 * deterministic in-memory store in `demo/importsStore.ts`.
 */

import { useReducer, useState } from "react";
import type { TFunction } from "i18next";
import { Trans, useTranslation } from "react-i18next";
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
import { displayIsoDate } from "../i18n/format";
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
  shortSha,
  SOURCE_IDS,
  sourceLabel,
} from "../imports/transforms";

export function ImportsPage(): React.JSX.Element {
  const { t } = useTranslation("imports");
  const [wizard, dispatch] = useReducer(wizardReducer, initialWizardState);

  return (
    <>
      <PageHeader title={t("page.title")} description={t("page.description")} />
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

function WizardSteps({ state }: { readonly state: WizardState }): React.JSX.Element {
  const { t } = useTranslation("imports");
  const activeIndex = STEP_ORDER.indexOf(state.step);
  return (
    <nav className="wizardSteps" aria-label={t("steps.ariaLabel")}>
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
          {t(`steps.${step}`)}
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
  const { t } = useTranslation("imports");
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
      eyebrow={t("upload.eyebrow")}
      title={t("upload.title")}
      actions={<Pill>{t("upload.stagedPill")}</Pill>}
    >
      <div className="wizardControls">
        <label className="fieldLabel" htmlFor="import-source">
          {t("upload.sourceLabel")}
          <select
            id="import-source"
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
            }}
          >
            <option value="">{t("upload.autoDetect")}</option>
            {SOURCE_IDS.map((value) => (
              <option key={value} value={value}>
                {sourceLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <label className="fieldLabel" htmlFor="import-entity">
          {t("upload.entityLabel")}
          <input
            id="import-entity"
            type="text"
            value={entityName}
            placeholder={t("upload.entityPlaceholder")}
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
        <strong>{busy ? t("upload.uploading") : t("upload.dropPrompt")}</strong>
        <span className="stateHint">{t("upload.fileHint")}</span>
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
          <strong>{t("upload.failed")}</strong>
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
  const { t } = useTranslation("imports");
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
      <Panel title={t("review.stagedTitle")}>
        <LoadingState label={t("review.stagedLabel")} />
      </Panel>
    );
  }
  if (sessionQuery.isError) {
    return (
      <Panel title={t("review.stagedTitle")}>
        <ErrorState label={t("review.stagedLabel")} error={sessionQuery.error} />
      </Panel>
    );
  }

  const session = sessionQuery.data;
  const holdingsSession = session.source === "nordnet_holdings";
  const pfaPortalKinds = new Set([
    "product",
    "policy_summary",
    "pfa_historical_balance",
    "pfa_contribution",
    "pfa_payout_projection",
  ]);
  const pfaHasProducts =
    session.source === "pfa" && session.rows.some((row) => row.kind === "product");
  const pfaPolicyOnly =
    session.source === "pfa" &&
    session.rows.length > 0 &&
    session.rows.every((row) => row.kind === "policy_summary");
  const pfaPortal =
    session.source === "pfa" && session.rows.some((row) => pfaPortalKinds.has(row.kind));
  const committing = state.step === "review" && state.busy;
  const discarding = discard.isPending;
  const busy = committing || discarding;
  const needsEntityName =
    (session.source === "growney" ||
      session.source === "growney_bundle" ||
      session.source === "pfa") &&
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
            response.counts.pfa_summaries > 0 &&
              response.counts.holding_snapshots === 0 &&
              response.counts.pfa_observations === 0
              ? t("review.notifyPolicySaved")
              : t("review.notifyCommitted", {
                  transactions: t("counts.transactions", { count: response.counts.transactions }),
                  snapshots: t("counts.holdingSnapshots", {
                    count: response.counts.holding_snapshots,
                  }),
                }),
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
        notify(t("review.notifyDiscarded"), "info");
      },
      onError: (error) => {
        dispatch({ type: "COMMIT_FAILED", message: error.message });
        notify(error.message, "error");
      },
    });
  };

  return (
    <Panel
      eyebrow={t("review.eyebrow", { source: sourceLabel(session.source) })}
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
        <p className="supporting">{t("review.emptyHoldings")}</p>
      )}
      {holdingsSession && (
        <p className="supporting">
          {t("review.holdingsSnapshot", {
            account: String(session.params["account_number"] ?? t("review.unknown")),
            asOf: displayIsoDate(String(session.params["as_of"] ?? t("review.unknown"))),
          })}
        </p>
      )}
      {pfaPortal && (
        <p className="supporting">
          {t(pfaHasProducts ? "review.pfaProductsAsOf" : "review.pfaPolicyAsOf", {
            asOf: displayIsoDate(String(session.params["as_of"])),
          })}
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
            {suggest.isPending ? t("suggestions.asking") : t("suggestions.suggest")}
          </button>
          {suggest.isSuccess && visibleSuggestions.length > 0 && (
            <>
              <label className="fieldLabel" htmlFor="suggestion-threshold">
                {t("suggestions.threshold", { confidence: confidenceLabel(threshold) })}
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
                {t("suggestions.acceptConfident", {
                  count: filterAtOrAboveConfidence(visibleSuggestions, threshold).length,
                })}
              </button>
            </>
          )}
          {suggest.isSuccess && visibleSuggestions.length === 0 && (
            <span className="supporting">{t("suggestions.noneOpen")}</span>
          )}
          {suggestionsUnavailable && (
            <span className="supporting">{t("suggestions.unavailable")}</span>
          )}
          {suggest.isError && !suggestionsUnavailable && (
            <span className="supporting" role="alert">
              {t("suggestions.failed", { message: suggest.error.message })}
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
          <strong>{t("review.actionFailed")}</strong>
          <p className="stateDetail">{state.error}</p>
        </div>
      )}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.25, alignItems: "flex-end", mt: 2 }}>
        {needsEntityName && (
          <label className="fieldLabel" htmlFor="commit-entity">
            {t("review.entityLabel")}
            <input
              id="commit-entity"
              type="text"
              value={entityName}
              placeholder={t("review.entityPlaceholder")}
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
            ? t("review.committing")
            : pfaPolicyOnly
              ? t("review.savePolicySummary")
              : t("review.commitRows", {
                  count: session.row_counts.total - session.row_counts.excluded,
                })}
        </Button>
        <Button variant="outlined" onClick={onDiscard} disabled={busy} sx={{ minHeight: 44 }}>
          {discarding ? t("review.discarding") : t("review.discard")}
        </Button>
        <Button
          variant="text"
          onClick={() => {
            dispatch({ type: "RESET" });
          }}
          disabled={busy}
          sx={{ minHeight: 44 }}
        >
          {t("review.backToUpload")}
        </Button>
      </Box>
      {!committable && (
        <p className="supporting">
          {session.rows.length > 0 && session.rows.every((row) => row.excluded)
            ? holdingsSession
              ? t("review.keepOnePosition")
              : t("review.keepOneRow")
            : t("review.fixErrors")}
        </p>
      )}
    </Panel>
  );
}

function RowCountsBar({ session }: { readonly session: ImportSessionWithRows }): React.JSX.Element {
  const { t } = useTranslation("imports");
  const counts = session.row_counts;
  return (
    <div className="rowCounts" aria-label={t("rowCounts.ariaLabel")}>
      <span className="badge tone-good">{t("rowCounts.ok", { count: counts.ok })}</span>
      <span className="badge tone-watch">
        {t("rowCounts.duplicates", { count: counts.warning })}
      </span>
      <span className="badge tone-critical">{t("rowCounts.errors", { count: counts.error })}</span>
      <span className="badge tone-info">{t("rowCounts.excluded", { count: counts.excluded })}</span>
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
  const { t } = useTranslation("imports");
  const [editingRowId, setEditingRowId] = useState<string | null>(null);

  return (
    <TableScroll>
      <table className="dataTable">
        <thead>
          <tr>
            <th scope="col">{t("rows.index")}</th>
            <th scope="col">{t("rows.kind")}</th>
            <th scope="col">{t("rows.status")}</th>
            <th scope="col">{t("rows.summary")}</th>
            <th scope="col">{t("rows.actions")}</th>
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
  const { t } = useTranslation("imports");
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
        <td>{rowKindLabel(row.kind, t)}</td>
        <td>
          <span className={`badge tone-${badge.tone}`}>{badge.label}</span>
          {row.edited && <span className="badge tone-info">{t("rows.badges.edited")}</span>}
          {row.suggested_by !== null && (
            <span
              className="badge tone-info"
              title={t("rows.badges.mappedVia", { tool: row.suggested_by })}
            >
              {t("rows.badges.aiMapped")}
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
                {editing ? t("rows.close") : t("rows.edit")}
              </button>
              <button
                type="button"
                className="buttonGhost"
                onClick={toggleExcluded}
                disabled={patch.isPending}
              >
                {row.excluded ? t("rows.include") : t("rows.exclude")}
              </button>
            </>
          )}
        </td>
      </tr>
      {sessionStaged && suggestions.length > 0 && (
        <tr className="suggestionRow">
          <td colSpan={5}>
            <div
              className="suggestionChips"
              aria-label={t("suggestions.rowAriaLabel", { index: row.row_index })}
            >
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
                    {t("suggestions.accept")}
                  </button>
                  <button
                    type="button"
                    className="buttonGhost"
                    onClick={() => {
                      onRejectSuggestion(suggestion);
                    }}
                  >
                    {t("suggestions.reject")}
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
  const { t } = useTranslation("imports");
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
          {pending ? t("rows.saving") : t("rows.saveRow")}
        </button>
        <button type="button" className="buttonGhost" onClick={onCancel} disabled={pending}>
          {t("rows.cancel")}
        </button>
      </div>
    </form>
  );
}

/* ---- step 3: done ---- */

function DonePanel({ state, dispatch }: StepProps): React.JSX.Element {
  const { t } = useTranslation("imports");
  if (state.step !== "done") {
    return <></>;
  }
  const counts = state.counts;
  const importAnother = (
    <Button variant="contained" onClick={() => dispatch({ type: "RESET" })} sx={{ minHeight: 44 }}>
      {t("done.importAnother")}
    </Button>
  );
  if (counts.pfa_summaries > 0 && counts.holding_snapshots === 0 && counts.pfa_observations === 0) {
    return (
      <Panel title={t("done.policyTitle")}>
        <p className="supporting">{t("done.policyHint")}</p>
        {importAnother}
      </Panel>
    );
  }
  return (
    <Panel
      eyebrow={t("done.eyebrow")}
      title={t("done.title")}
      actions={<Pill>{t("done.writtenPill")}</Pill>}
    >
      <div className="rowCounts">
        <span className="badge tone-good">
          {t("counts.transactions", { count: counts.transactions })}
        </span>
        <span className="badge tone-good">
          {t("counts.holdingSnapshots", { count: counts.holding_snapshots })}
        </span>
        {counts.pfa_summaries > 0 && (
          <span className="badge tone-info">
            {t("counts.pfaSummaries", { count: counts.pfa_summaries })}
          </span>
        )}
        {counts.pfa_observations > 0 && (
          <span className="badge tone-info">
            {t("counts.pfaObservations", { count: counts.pfa_observations })}
          </span>
        )}
        <span className="badge tone-info">{t("counts.accounts", { count: counts.accounts })}</span>
        <span className="badge tone-info">{t("counts.entities", { count: counts.entities })}</span>
        <span className="badge tone-info">
          {t("counts.instruments", { count: counts.instruments })}
        </span>
      </div>
      <p className="supporting">
        <Trans
          ns="imports"
          i18nKey="done.refreshHint"
          components={{ overviewLink: <Link to="/" /> }}
        />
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
  const { t } = useTranslation("imports");
  const sessions = useImportSessions();

  return (
    <Panel
      eyebrow={t("history.eyebrow")}
      title={t("history.title")}
      actions={<Pill>{t("history.sessions", { count: sessions.data?.total ?? 0 })}</Pill>}
    >
      {sessions.isPending && <LoadingState label={t("history.label")} />}
      {sessions.isError && <ErrorState label={t("history.label")} error={sessions.error} />}
      {sessions.data !== undefined && sessions.data.sessions.length === 0 && (
        <p className="supporting">{t("history.empty")}</p>
      )}
      {sessions.data !== undefined && sessions.data.sessions.length > 0 && (
        <TableScroll>
          <table className="dataTable">
            <thead>
              <tr>
                <th scope="col">{t("history.file")}</th>
                <th scope="col">{t("history.source")}</th>
                <th scope="col">{t("history.status")}</th>
                <th scope="col">{t("history.rows")}</th>
                <th scope="col">{t("history.created")}</th>
                <th scope="col">{t("history.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {sessions.data.sessions.map((session) => (
                <tr key={session.id}>
                  <td className="rowSummary">{session.original_filename}</td>
                  <td>{sourceLabel(session.source)}</td>
                  <td>
                    <span className={`badge tone-${statusTone(session.status)}`}>
                      {sessionStatusLabel(session.status, t)}
                    </span>
                  </td>
                  <td className="num">
                    {t("history.rowsOk", {
                      ok: session.row_counts.ok,
                      total: session.row_counts.total,
                    })}
                    {session.row_counts.error > 0 &&
                      ` · ${t("rowCounts.errors", { count: session.row_counts.error })}`}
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
                        {t("history.resume")}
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

type ImportsT = TFunction<"imports">;

function rowKindLabel(kind: string, t: ImportsT): string {
  switch (kind) {
    case "transaction":
    case "holding":
    case "cash_balance":
    case "balance":
    case "scheme":
    case "product":
    case "policy_summary":
    case "pfa_historical_balance":
    case "pfa_contribution":
    case "pfa_payout_projection":
      return t(`rows.kinds.${kind}`);
    default:
      return kind;
  }
}

function sessionStatusLabel(status: string, t: ImportsT): string {
  switch (status) {
    case "staged":
    case "committed":
    case "discarded":
    case "expired":
      return t(`history.statuses.${status}`);
    default:
      return status;
  }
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
