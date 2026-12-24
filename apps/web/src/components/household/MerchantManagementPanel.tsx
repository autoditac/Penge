import { useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import type {
  HouseholdMerchant,
  HouseholdMerchantAlias,
  VendorIndexStatus,
  VendorReferenceCandidate,
  VendorReferenceSearchResult,
} from "../../household/types";
import { displayHouseholdTimestamp } from "../../household/display";
import { numberFormat } from "../../i18n/format";
import { EmptyState, Pill } from "../primitives";
import { LineIcon } from "../LineIcon";

type MerchantManagementPanelProps = {
  readonly merchants: readonly HouseholdMerchant[];
  readonly aliases: readonly HouseholdMerchantAlias[];
  readonly selectedMerchantId: string | null;
  readonly vendorStatus?: VendorIndexStatus | undefined;
  readonly vendorStatusLoading?: boolean;
  readonly vendorStatusError?: string | null;
  readonly saving: boolean;
  readonly error: string | null;
  readonly referenceSearch?: VendorReferenceSearchResult | null | undefined;
  readonly referenceSearchLoading?: boolean;
  readonly referenceSearchError?: string | null;
  readonly onSelectMerchant: (merchantId: string | null) => void;
  readonly onSaveMerchant: (
    merchantId: string,
    expectedRevision: number,
    update: {
      readonly name: string;
      readonly identityKind: HouseholdMerchant["identityKind"];
      readonly confirmed: boolean;
    },
  ) => void;
  readonly onCreateMerchant?: (update: {
    readonly name: string;
    readonly identityKind: HouseholdMerchant["identityKind"];
    readonly confirmed: boolean;
  }) => void;
  readonly onArchiveMerchant: (merchantId: string, expectedRevision: number) => void;
  readonly onSaveAlias: (
    alias: HouseholdMerchantAlias | null,
    update: {
      readonly merchantId: string;
      readonly provider: string;
      readonly label: string;
      readonly confirmed: boolean;
    },
  ) => void;
  readonly onSearchReference?: ((query: string) => void) | undefined;
  readonly onSelectReference?: ((candidate: VendorReferenceCandidate) => void) | undefined;
};

const identityKinds: readonly HouseholdMerchant["identityKind"][] = [
  "stable",
  "processor",
  "marketplace",
  "mixed",
  "unknown",
];

export function MerchantManagementPanel({
  merchants,
  aliases,
  selectedMerchantId,
  vendorStatus,
  vendorStatusLoading = false,
  vendorStatusError = null,
  onCreateMerchant,
  saving,
  error,
  referenceSearch = null,
  referenceSearchLoading = false,
  referenceSearchError = null,
  onSelectMerchant,
  onSaveMerchant,
  onArchiveMerchant,
  onSaveAlias,
  onSearchReference,
  onSelectReference,
}: MerchantManagementPanelProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const [referenceQuery, setReferenceQuery] = useState("");
  const [submittedReferenceQuery, setSubmittedReferenceQuery] = useState<string | null>(null);
  const selectedMerchant = merchants.find((merchant) => merchant.id === selectedMerchantId) ?? null;
  const selectedAliases =
    selectedMerchant === null
      ? []
      : aliases.filter((alias) => alias.merchantId === selectedMerchant.id);

  return (
    <Stack spacing={2}>
      {vendorStatus !== undefined ? <VendorReferenceStatus status={vendorStatus} /> : null}
      {vendorStatusLoading ? <Alert severity="info">{t("merchants.statusLoading")}</Alert> : null}
      {vendorStatusError !== null ? (
        <Alert severity="error">{t("merchants.statusError", { message: vendorStatusError })}</Alert>
      ) : null}
      {error !== null ? <Alert severity="error">{error}</Alert> : null}
      {onSearchReference !== undefined && onSelectReference !== undefined ? (
        <VendorReferenceSearch
          query={referenceQuery}
          result={submittedReferenceQuery === referenceQuery.trim() ? referenceSearch : null}
          loading={referenceSearchLoading}
          error={referenceSearchError}
          saving={saving}
          hasSelectedMerchant={selectedMerchantId !== null}
          onQueryChange={setReferenceQuery}
          onSearch={() => {
            const query = referenceQuery.trim();
            setSubmittedReferenceQuery(query);
            onSearchReference(query);
          }}
          onSelect={onSelectReference}
        />
      ) : null}
      <Paper variant="outlined" sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5 }}>
        <Typography component="h2" variant="h6" sx={{ fontWeight: 700, mb: 1 }}>
          {t("merchants.title")}
        </Typography>
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          {t("merchants.intro")}
        </Typography>
        {onCreateMerchant !== undefined ? (
          <Button
            variant="outlined"
            startIcon={<LineIcon name="add" />}
            onClick={() => onSelectMerchant(null)}
            sx={{ mb: 1.5 }}
          >
            {t("merchants.add")}
          </Button>
        ) : null}
        {merchants.length === 0 ? (
          <EmptyState label={t("merchants.emptyLabel")} />
        ) : (
          <FormControl size="small" fullWidth sx={{ mb: 2 }}>
            <InputLabel id="merchant-identity-label">{t("merchants.select")}</InputLabel>
            <Select
              labelId="merchant-identity-label"
              label={t("merchants.select")}
              value={selectedMerchantId ?? ""}
              onChange={(event) =>
                onSelectMerchant(event.target.value === "" ? null : event.target.value)
              }
            >
              {merchants.map((merchant) => (
                <MenuItem key={merchant.id} value={merchant.id}>
                  {merchant.name}
                  {merchant.archived ? t("archivedSuffix") : ""}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        )}
        {selectedMerchant !== null ? (
          <Stack spacing={2}>
            <MerchantIdentityEditor
              key={`${selectedMerchant.id}:${selectedMerchant.revision}`}
              merchant={selectedMerchant}
              saving={saving}
              onSave={(update) =>
                onSaveMerchant(selectedMerchant.id, selectedMerchant.revision, update)
              }
              onArchive={() => onArchiveMerchant(selectedMerchant.id, selectedMerchant.revision)}
            />
            <AliasManager
              key={`${selectedMerchant.id}:${selectedAliases
                .map((alias) => `${alias.id}-${alias.revision}`)
                .join(":")}`}
              merchantId={selectedMerchant.id}
              aliases={selectedAliases}
              saving={saving}
              onSave={onSaveAlias}
            />
          </Stack>
        ) : onCreateMerchant !== undefined ? (
          <NewMerchantEditor saving={saving} onSave={onCreateMerchant} />
        ) : null}
      </Paper>
    </Stack>
  );
}

function NewMerchantEditor({
  saving,
  onSave,
}: {
  readonly saving: boolean;
  readonly onSave: NonNullable<MerchantManagementPanelProps["onCreateMerchant"]>;
}): React.JSX.Element {
  const [name, setName] = useState("");
  const [identityKind, setIdentityKind] = useState<HouseholdMerchant["identityKind"]>("unknown");
  const [confirmed, setConfirmed] = useState(false);
  const { t } = useTranslation("household");
  return (
    <Stack spacing={1.25} aria-label={t("merchants.createLabel")}>
      <TextField
        label={t("merchants.name")}
        value={name}
        onChange={(event) => setName(event.target.value)}
        fullWidth
      />
      <FormControl size="small" sx={{ maxWidth: 240 }}>
        <InputLabel id="new-merchant-identity-kind-label">{t("merchants.identityKind")}</InputLabel>
        <Select
          labelId="new-merchant-identity-kind-label"
          label={t("merchants.identityKind")}
          value={identityKind}
          onChange={(event) => {
            const next = identityKinds.find((kind) => kind === event.target.value);
            if (next !== undefined) {
              setIdentityKind(next);
            }
          }}
        >
          {identityKinds.map((kind) => (
            <MenuItem key={kind} value={kind}>
              {t(`enums.identityKind.${kind}`)}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <FormControlLabel
        control={
          <Checkbox
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            slotProps={{ input: { "aria-label": t("merchants.confirmNewLabel") } }}
          />
        }
        label={t("merchants.confirm")}
      />
      <Button
        variant="contained"
        disabled={saving || name.trim() === ""}
        onClick={() => onSave({ name: name.trim(), identityKind, confirmed })}
        sx={{ alignSelf: "flex-start" }}
      >
        {t("merchants.create")}
      </Button>
    </Stack>
  );
}

function MerchantIdentityEditor({
  merchant,
  saving,
  onSave,
  onArchive,
}: {
  readonly merchant: HouseholdMerchant;
  readonly saving: boolean;
  readonly onSave: (update: {
    readonly name: string;
    readonly identityKind: HouseholdMerchant["identityKind"];
    readonly confirmed: boolean;
  }) => void;
  readonly onArchive: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(merchant.name);
  const [identityKind, setIdentityKind] = useState(merchant.identityKind);
  const [confirmed, setConfirmed] = useState(merchant.confirmed);
  const isValid = name.trim() !== "";
  const { t } = useTranslation("household");

  return (
    <Stack spacing={1.25}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={1.25}>
        <TextField
          label={t("merchants.name")}
          value={name}
          onChange={(event) => setName(event.target.value)}
          fullWidth
        />
        <FormControl size="small" sx={{ minWidth: { sm: 200 } }}>
          <InputLabel id="merchant-identity-kind-label">{t("merchants.identityKind")}</InputLabel>
          <Select
            labelId="merchant-identity-kind-label"
            label={t("merchants.identityKind")}
            value={identityKind}
            onChange={(event) => {
              const next = identityKinds.find((kind) => kind === event.target.value);
              if (next !== undefined) {
                setIdentityKind(next);
              }
            }}
          >
            {identityKinds.map((kind) => (
              <MenuItem key={kind} value={kind}>
                {t(`enums.identityKind.${kind}`)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Stack>
      <FormControlLabel
        control={
          <Checkbox
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            slotProps={{ input: { "aria-label": t("merchants.confirmLabel") } }}
          />
        }
        label={t("merchants.confirm")}
      />
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
        <Button
          variant="contained"
          disabled={saving || !isValid || merchant.archived}
          onClick={() => onSave({ name: name.trim(), identityKind, confirmed })}
        >
          {t("merchants.save")}
        </Button>
        {!merchant.archived ? (
          <Button color="warning" disabled={saving} onClick={onArchive}>
            {t("merchants.archive")}
          </Button>
        ) : (
          <Pill tone="neutral">{t("merchants.archived")}</Pill>
        )}
      </Stack>
      {merchant.referenceSource !== null ? (
        <Typography color="text.secondary" sx={{ fontSize: "0.82rem" }}>
          {t("merchants.publicReference", {
            source: merchant.referenceSource,
            key: merchant.referenceKey ?? t("merchants.noSourceKey"),
            version: merchant.referenceVersion ?? t("merchants.unknownVersion"),
          })}
        </Typography>
      ) : null}
    </Stack>
  );
}

function AliasManager({
  merchantId,
  aliases,
  saving,
  onSave,
}: {
  readonly merchantId: string;
  readonly aliases: readonly HouseholdMerchantAlias[];
  readonly saving: boolean;
  readonly onSave: MerchantManagementPanelProps["onSaveAlias"];
}): React.JSX.Element {
  const [provider, setProvider] = useState("");
  const [label, setLabel] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [editingAlias, setEditingAlias] = useState<HouseholdMerchantAlias | null>(null);

  function editAlias(alias: HouseholdMerchantAlias): void {
    setEditingAlias(alias);
    setProvider(alias.provider);
    setLabel(alias.label);
    setConfirmed(alias.confirmed);
  }
  const { t } = useTranslation("household");

  return (
    <Box>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
        {t("aliases.title")}
      </Typography>
      {aliases.length === 0 ? (
        <Typography color="text.secondary" sx={{ mb: 1 }}>
          {t("aliases.empty")}
        </Typography>
      ) : (
        <Stack spacing={0.75} component="ul" sx={{ m: 0, mb: 1.5, p: 0, listStyle: "none" }}>
          {aliases.map((alias) => (
            <Box
              component="li"
              key={alias.id}
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 1,
                py: 0.75,
                borderBottom: "1px solid",
                borderColor: "divider",
              }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography component="strong">{alias.label}</Typography>
                <Typography component="small" color="text.secondary" sx={{ display: "block" }}>
                  {t("aliases.detail", {
                    provider: alias.provider,
                    key: alias.normalizedKey,
                    revision: alias.revision,
                  })}
                </Typography>
              </Box>
              <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                <Pill tone={alias.confirmed ? "good" : "watch"}>
                  {alias.confirmed ? t("aliases.confirmed") : t("aliases.needsConfirmation")}
                </Pill>
                <Button
                  onClick={() => editAlias(alias)}
                  disabled={saving}
                  aria-label={t("aliases.editLabel", { label: alias.label })}
                >
                  {t("aliases.edit")}
                </Button>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
      <Stack spacing={1.25}>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.25}>
          <TextField
            label={t("aliases.provider")}
            value={provider}
            onChange={(event) => setProvider(event.target.value)}
            sx={{ minWidth: { sm: 180 } }}
          />
          <TextField
            label={t("aliases.label")}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            fullWidth
          />
        </Stack>
        <FormControlLabel
          control={
            <Checkbox
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              slotProps={{ input: { "aria-label": t("aliases.confirmLabel") } }}
            />
          }
          label={t("aliases.confirm")}
        />
        <Button
          variant="outlined"
          startIcon={<LineIcon name="add" />}
          disabled={saving || provider.trim() === "" || label.trim() === ""}
          onClick={() =>
            onSave(editingAlias, {
              merchantId,
              provider: provider.trim(),
              label: label.trim(),
              confirmed,
            })
          }
          sx={{ alignSelf: "flex-start" }}
        >
          {editingAlias === null ? t("aliases.add") : t("aliases.save")}
        </Button>
        {editingAlias !== null ? (
          <Button
            onClick={() => {
              setEditingAlias(null);
              setProvider("");
              setLabel("");
              setConfirmed(false);
            }}
            disabled={saving}
            sx={{ alignSelf: "flex-start" }}
          >
            {t("aliases.cancelEdit")}
          </Button>
        ) : null}
      </Stack>
    </Box>
  );
}

function VendorReferenceStatus({
  status,
}: {
  readonly status: VendorIndexStatus;
}): React.JSX.Element {
  const statusTone =
    status.status === "current"
      ? "good"
      : status.status === "failed" || status.status === "stale"
        ? "watch"
        : "info";
  const { t } = useTranslation("household");
  const notAvailable = t("merchants.status.notAvailable");
  const timestamp = (value: string | null, fallback: string): string =>
    value === null ? fallback : displayHouseholdTimestamp(value);

  return (
    <Paper
      component="section"
      variant="outlined"
      aria-label={t("merchants.status.label")}
      sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5, overflowWrap: "anywhere" }}
    >
      <Stack spacing={1}>
        <Stack
          direction="row"
          useFlexGap
          spacing={1}
          sx={{ alignItems: "center", flexWrap: "wrap" }}
        >
          <Typography component="h2" variant="h6" sx={{ fontWeight: 700 }}>
            {t("merchants.status.title")}
          </Typography>
          <Pill tone={statusTone}>{t(`enums.indexStatus.${status.status}`)}</Pill>
        </Stack>
        <Typography color="text.secondary">
          {status.sourceId}
          {status.sourceVersion === null
            ? ""
            : ` · ${t("merchants.status.version", { version: status.sourceVersion })}`}
          {status.recordCount === null
            ? ""
            : ` · ${t("merchants.status.entries", {
                count: status.recordCount,
                n: numberFormat().format(status.recordCount),
              })}`}
          {status.checksum === null ? "" : ` · SHA-256 ${status.checksum}`}
        </Typography>
        {status.packageIntegrity !== null || status.candidateIntegrity !== null ? (
          <Typography color="text.secondary" sx={{ fontSize: "0.84rem" }}>
            {t("merchants.status.integrity", {
              package: status.packageIntegrity ?? notAvailable,
              candidate: status.candidateIntegrity ?? notAvailable,
            })}
          </Typography>
        ) : null}
        <Typography color="text.secondary" sx={{ fontSize: "0.84rem" }}>
          {t("merchants.status.timestamps", {
            generated: timestamp(status.sourceGeneratedAt, notAvailable),
            checked: timestamp(status.lastCheckedAt, notAvailable),
            attempt: timestamp(status.lastAttemptAt, notAvailable),
            success: timestamp(status.lastSuccessAt, notAvailable),
          })}
        </Typography>
        <Typography color="text.secondary" sx={{ fontSize: "0.84rem" }}>
          {t("merchants.status.snapshot", {
            started: timestamp(status.snapshotStartedAt, t("merchants.status.notStarted")),
            completed: timestamp(status.snapshotCompletedAt, t("merchants.status.notCompleted")),
            candidate: status.candidateVersion ?? t("merchants.status.none"),
            generation: status.activeGenerationId ?? t("merchants.status.none"),
          })}
        </Typography>
        {status.errorMessage !== null ? (
          <Alert severity="warning">
            {status.errorCode === null ? "" : `${status.errorCode}: `}
            {status.errorMessage}
          </Alert>
        ) : status.status === "never_refreshed" ? (
          <Alert severity="info">{t("merchants.status.neverImported")}</Alert>
        ) : null}
        <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: "wrap" }}>
          <ExternalProvenanceLink label={t("merchants.status.provenance")} url={status.sourceUrl} />
          <ExternalProvenanceLink label={status.attribution} url={status.attributionUrl} />
          {status.license === null ? null : (
            <Typography color="text.secondary" sx={{ fontSize: "0.82rem" }}>
              {t("merchants.status.license", { license: status.license })}
            </Typography>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
}

function VendorReferenceSearch({
  query,
  result,
  loading,
  error,
  saving,
  hasSelectedMerchant,
  onQueryChange,
  onSearch,
  onSelect,
}: {
  readonly query: string;
  readonly result: VendorReferenceSearchResult | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly saving: boolean;
  readonly hasSelectedMerchant: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSearch: () => void;
  readonly onSelect: (candidate: VendorReferenceCandidate) => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Paper
      component="section"
      variant="outlined"
      aria-label={t("merchants.search.label")}
      sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5 }}
    >
      <Stack spacing={1.5}>
        <Box>
          <Typography component="h2" variant="h6" sx={{ fontWeight: 700 }}>
            {t("merchants.search.title")}
          </Typography>
          <Typography color="text.secondary">{t("merchants.search.intro")}</Typography>
        </Box>
        <Stack
          component="form"
          direction={{ xs: "column", sm: "row" }}
          spacing={1}
          onSubmit={(event) => {
            event.preventDefault();
            onSearch();
          }}
        >
          <TextField
            label={t("merchants.search.query")}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            fullWidth
          />
          <Button
            type="submit"
            variant="contained"
            disabled={saving || query.trim() === ""}
            sx={{ minWidth: 140, minHeight: 44 }}
          >
            {t("merchants.search.submit")}
          </Button>
        </Stack>
        {error !== null ? <Alert severity="error">{error}</Alert> : null}
        {loading ? <Alert severity="info">{t("merchants.search.loading")}</Alert> : null}
        {!hasSelectedMerchant ? (
          <Alert severity="info">{t("notify.selectMerchantBeforeLink")}</Alert>
        ) : null}
        {result !== null ? (
          <Stack spacing={1}>
            {result.sourceStatus === "stale" || result.sourceStatus === "failed" ? (
              <Alert severity="warning">
                {t("merchants.search.degradedIndex", {
                  status: t(`enums.indexStatus.${result.sourceStatus}`),
                })}
              </Alert>
            ) : null}
            <Pill
              tone={
                result.matchStatus === "unique"
                  ? "good"
                  : result.matchStatus === "ambiguous"
                    ? "watch"
                    : "neutral"
              }
            >
              {t(`enums.matchStatus.${result.matchStatus}`)}
            </Pill>
            {result.matchStatus === "no_match" ? (
              <Typography color="text.secondary">{t("merchants.search.noMatch")}</Typography>
            ) : (
              <Stack component="ul" spacing={1} sx={{ m: 0, p: 0, listStyle: "none" }}>
                {result.candidates.map((candidate) => (
                  <VendorReferenceCandidateRow
                    key={`${candidate.sourceVersion}:${candidate.sourceKey}`}
                    candidate={candidate}
                    saving={saving}
                    onSelect={() => onSelect(candidate)}
                  />
                ))}
              </Stack>
            )}
            {result.truncated ? (
              <Alert severity="info">
                {t("merchants.search.truncated", { limit: result.limit })}
              </Alert>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Paper>
  );
}

function VendorReferenceCandidateRow({
  candidate,
  saving,
  onSelect,
}: {
  readonly candidate: VendorReferenceCandidate;
  readonly saving: boolean;
  readonly onSelect: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Box
      component="li"
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 1,
        py: 1,
        borderBottom: "1px solid",
        borderColor: "divider",
      }}
    >
      <Box sx={{ minWidth: 0, flex: "1 1 18rem" }}>
        <Typography component="strong">{candidate.name}</Typography>
        <Typography component="small" color="text.secondary" sx={{ display: "block" }}>
          {t("merchants.candidate.detail", {
            category: candidate.categoryPath ?? t("merchants.candidate.noCategory"),
            key: candidate.sourceKey,
            version: candidate.sourceVersion,
            license: candidate.license,
          })}
        </Typography>
        {candidate.aliases.length > 0 ? (
          <Typography component="small" color="text.secondary" sx={{ display: "block" }}>
            {t("merchants.candidate.aliases", { aliases: candidate.aliases.join(", ") })}
          </Typography>
        ) : null}
      </Box>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <ExternalProvenanceLink label={t("merchants.candidate.source")} url={candidate.sourceUrl} />
        <Button
          disabled={saving}
          onClick={onSelect}
          aria-label={t("merchants.candidate.linkLabel", { name: candidate.name })}
        >
          {t("merchants.candidate.link")}
        </Button>
      </Stack>
    </Box>
  );
}

function ExternalProvenanceLink({
  label,
  url,
}: {
  readonly label: string;
  readonly url: string | null;
}): React.JSX.Element | null {
  const safeUrl = safeHttpUrl(url);
  if (safeUrl === null) {
    return null;
  }
  return (
    <Typography component="a" href={safeUrl} target="_blank" rel="noopener noreferrer">
      {label}
    </Typography>
  );
}

function safeHttpUrl(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
